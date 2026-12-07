const express = require('express');
const router = express.Router();
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const verifyToken = require('../middlewares/verifyToken');
const User = require('../models/User');
const logger = require('../utils/logger');
const { maskEmail } = require('../utils/pii');
const superReaderService = require('../services/superReaderService');
const bilheteService = require('../services/bilheteService');

// Mapeamento locale → moeda → priceId
const LOCALE_CURRENCY = {
  'pt-br': 'brl', 'pt': 'brl',
  'en-us': 'usd', 'en-gb': 'usd', 'en': 'usd',
  'es': 'usd', 'es-mx': 'usd', 'es-ar': 'usd',
  'fr': 'eur', 'de': 'eur', 'it': 'eur', 'nl': 'eur',
  'ja': 'usd', 'ko': 'usd', 'zh': 'usd',
};

function getPriceIdForLocale(locale) {
  const lang = (locale || '').toLowerCase();
  const currency = LOCALE_CURRENCY[lang] || LOCALE_CURRENCY[lang.split('-')[0]] || 'brl';
  const map = {
    brl: process.env.STRIPE_PRICE_ID_BRL || process.env.STRIPE_PRICE_ID,
    usd: process.env.STRIPE_PRICE_ID_USD || process.env.STRIPE_PRICE_ID,
    eur: process.env.STRIPE_PRICE_ID_EUR || process.env.STRIPE_PRICE_ID,
  };
  return { priceId: map[currency] || process.env.STRIPE_PRICE_ID, currency };
}

// GET /api/payment/precos — preços REAIS do Stripe, fonte única do valor
// mostrado no app. Antes, o botão "Assinar Premium" exibia valores fixos no
// código (utils/localizedPrice.ts), que passavam a mentir assim que o preço
// mudasse no painel do Stripe. Público (a tela de assinatura é vista antes de
// qualquer ação de conta) e com cache em memória — o preço muda raramente e o
// webhook do Stripe não avisa mudança de Price.
const CACHE_PRECOS_MS = 10 * 60 * 1000;
let cachePrecos = { em: 0, dados: null };

router.get('/precos', async (req, res) => {
  try {
    if (cachePrecos.dados && Date.now() - cachePrecos.em < CACHE_PRECOS_MS) {
      return res.json(cachePrecos.dados);
    }

    const ids = {
      brl: process.env.STRIPE_PRICE_ID_BRL || process.env.STRIPE_PRICE_ID,
      usd: process.env.STRIPE_PRICE_ID_USD || process.env.STRIPE_PRICE_ID,
      eur: process.env.STRIPE_PRICE_ID_EUR || process.env.STRIPE_PRICE_ID,
    };

    const precos = {};
    for (const [moeda, id] of Object.entries(ids)) {
      if (!id) continue;
      try {
        const price = await stripe.prices.retrieve(id);
        if (price && typeof price.unit_amount === 'number') {
          precos[moeda] = { centavos: price.unit_amount, moeda: price.currency };
        }
      } catch (err) {
        // Um Price inválido não pode derrubar os outros — o app cai no valor
        // de reserva só dessa moeda.
        logger.warn(`[Payment] Price ${moeda} não pôde ser lido no Stripe: ${err.message}`);
      }
    }

    const dados = { precos };
    cachePrecos = { em: Date.now(), dados };
    res.json(dados);
  } catch (err) {
    logger.error('[Payment] GET /precos', err);
    res.status(500).json({ error: 'Erro ao consultar os preços.' });
  }
});

// Criar sessão de checkout (aceita locale para multi-currency)
router.post('/create-checkout', verifyToken, async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user) return res.status(404).json({ error: "Usuário não encontrado." });

    let customerId = user.stripeCustomerId;
    if (!customerId) {
      const existing = await stripe.customers.list({ email: user.email, limit: 1 });
      if (existing.data.length > 0) {
        customerId = existing.data[0].id;
      } else {
        const customer = await stripe.customers.create({ email: user.email, name: user.nome });
        customerId = customer.id;
      }
      user.stripeCustomerId = customerId;
      await user.save();
    }

    const { locale } = req.body || {};
    const { priceId } = getPriceIdForLocale(locale);

    const sessionParams = {
      customer: customerId,
      payment_method_types: ['card'],
      line_items: [{ price: priceId, quantity: 1 }],
      mode: 'subscription',
      success_url: `${process.env.FRONTEND_URL}/?payment=success`,
      cancel_url: `${process.env.FRONTEND_URL}/?payment=cancelled`,
    };

    // Stripe locale para traduzir a página de checkout
    const stripeLocale = (locale || '').split('-')[0];
    if (stripeLocale && stripeLocale !== 'pt') {
      sessionParams.locale = stripeLocale;
    }

    const session = await stripe.checkout.sessions.create(sessionParams);

    res.json({ url: session.url });
  } catch (err) {
    logger.error("[Stripe Checkout Error]", err);
    res.status(500).json({ error: "Erro ao criar sessão de pagamento." });
  }
});

// Webhook do Stripe
router.post('/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  if (!process.env.STRIPE_WEBHOOK_SECRET) {
    logger.error("[Webhook] STRIPE_WEBHOOK_SECRET não configurado.");
    return res.status(500).send("Webhook não configurado no servidor.");
  }

  const sig = req.headers['stripe-signature'];
  let event;

  try {
    event = stripe.webhooks.constructEvent(req.body, sig, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    logger.error("[Webhook Signature Error]", err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  try {
    if (event.type === 'checkout.session.completed') {
      const session = event.data.object;

      // Super Reader (Fase 4, Bloco 3): apoio direto ao autor de uma obra —
      // sessão mode: 'payment' criada por superReaderService.criarSessaoDeApoio
      // com metadata.tipo === 'super_reader'. Trata ANTES do caminho Premium
      // (abaixo) e retorna — não é assinatura, não pode cair na busca por
      // stripeCustomerId. Falha na gravação cai no catch geral (500) —
      // o Stripe reenvia e o upsert do serviço absorve o retry.
      if (session.metadata?.tipo === 'super_reader') {
        // Guard de payment_status: hoje inalcançável (checkout.session.completed
        // com cartão só dispara já pago), mas fecha a porta para quando Pix/
        // boleto entrarem — esses métodos completam a sessão como 'unpaid' e só
        // confirmam o pagamento depois, de forma assíncrona.
        if (session.payment_status && session.payment_status !== 'paid') {
          logger.warn(`[SuperReader] Sessão ${session.id} com payment_status=${session.payment_status} — não registrada (aguardando pagamento).`);
          return res.json({ received: true });
        }
        const contribuicao = await superReaderService.registrarContribuicao(session);
        logger.info(`[SuperReader] Contribuição registrada: ${session.amount_total} ${session.currency} (canal ${session.metadata.channelId})`);

        // Gatilho de recálculo (Etapa 11 do PDF, Task 5): fire-and-forget,
        // SEM await — o webhook do Stripe não pode esperar o recálculo para
        // responder (e o Stripe reenvia se a resposta demorar demais).
        require('../services/recommendationService').dispararRecalculo(contribuicao.seriesId, 'super_reader');

        return res.json({ received: true });
      }

      // Bilhete de Cinema (Fase 7, frente C): compra avulsa de obra fechada,
      // sessão mode: 'payment' criada por bilheteService.criarSessaoDeCompra.
      // Mesmo tratamento do Super Reader: trata ANTES do caminho Premium e
      // retorna; o upsert por stripeSessionId absorve o reenvio do Stripe.
      // O estorno do bilhete é tratado mais abaixo, em `charge.refunded`.
      if (session.metadata?.tipo === 'bilhete_cinema') {
        if (session.payment_status && session.payment_status !== 'paid') {
          logger.warn(`[Bilhete] Sessão ${session.id} com payment_status=${session.payment_status} — não registrada (aguardando pagamento).`);
          return res.json({ received: true });
        }
        const bilhete = await bilheteService.registrarCompra(session);
        if (bilhete.status === 'duplicado') return res.json({ received: true }); // ja avisado em registrarCompra
        logger.info(`[Bilhete] Compra registrada: ${session.amount_total} ${session.currency} (obra ${session.metadata.seriesId})`);
        require('../services/recommendationService').dispararRecalculo(bilhete.seriesId, 'bilhete_cinema');
        return res.json({ received: true });
      }

      const customerId = session.customer;

      // Sessão avulsa sem customer (ex.: doação genérica, "send test webhook"
      // do painel do Stripe): filtro { stripeCustomerId: null } casaria campo
      // null E AUSENTE no Mongo — findOne devolveria um usuário arbitrário e
      // ele viraria Premium de graça. Sem customer, não há o que ativar.
      if (!customerId) {
        logger.warn('[Webhook] checkout.session.completed sem customer — ignorado (não é Premium).');
        return res.json({ received: true });
      }

      const user = await User.findOne({ stripeCustomerId: customerId });
      if (user) {
        user.isPremium = true;
        user.stripeSubscriptionId = session.subscription;
        user.premiumExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
        await user.save();
        logger.info(`Premium ativado para: ${maskEmail(user.email)}`);
      } else {
        logger.warn(`[Webhook] Nenhum usuário encontrado para stripeCustomerId: ${customerId}`);
      }
    }

    // Renovação mensal. SEM este evento, `premiumExpiresAt` congelava nos 30
    // dias gravados na primeira cobrança: o assinante que continuava pagando
    // voltava a ver anúncio (utils/premium.ts isPremiumActive) e sumia da
    // contagem de assinantes do pool de royalties
    // (services/royaltyReportService.js). Idempotente: grava uma data
    // ABSOLUTA vinda da própria fatura, então reenvio do Stripe não acumula.
    if (event.type === 'invoice.paid') {
      const invoice = event.data.object;
      const assinaturaId = invoice.subscription;
      const clienteId = invoice.customer;

      const user = assinaturaId
        ? await User.findOne({ stripeSubscriptionId: assinaturaId })
          || (clienteId ? await User.findOne({ stripeCustomerId: clienteId }) : null)
        : (clienteId ? await User.findOne({ stripeCustomerId: clienteId }) : null);

      if (!user) {
        logger.warn('[Webhook] invoice.paid sem usuário correspondente — ignorado.');
        return res.json({ received: true });
      }

      // Fim do período pago: a linha da assinatura traz o intervalo cobrado.
      // `period_end` da fatura serve de reserva; os 30 dias só entram se o
      // Stripe não mandar nenhum dos dois (nunca visto, mas o usuário não
      // pode perder o Premium por causa de um campo ausente).
      const linha = (invoice.lines && invoice.lines.data || []).find(l => l.period && l.period.end);
      const fimEmSegundos = (linha && linha.period.end) || invoice.period_end;
      user.premiumExpiresAt = fimEmSegundos
        ? new Date(fimEmSegundos * 1000)
        : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
      user.isPremium = true;
      if (assinaturaId && !user.stripeSubscriptionId) user.stripeSubscriptionId = assinaturaId;
      await user.save();
      logger.info(`[Webhook] Assinatura renovada até ${user.premiumExpiresAt.toISOString()} para: ${maskEmail(user.email)}`);
    }

    // Estorno feito no painel do Stripe (Fase 7, frente C): se for o pagamento
    // de um Bilhete de Cinema e houver estorno (parcial ou total), o acesso daquela compra é
    // bloqueado sozinho e ela sai do repasse. Idempotente (reenvio não muda
    // nada) e só chega aqui com assinatura conferida. Cobrança que não é de
    // bilhete (Premium, Super Reader) passa direto.
    if (event.type === 'charge.refunded') {
      const resultado = await bilheteService.revogarPorEstorno(event.data.object);
      if (resultado.acao === 'revogado') {
        logger.info(`[Bilhete] Estorno recebido: bilhete ${resultado.bilhete._id} revogado.`);
      } else if (resultado.acao === 'duplicado_estornado') {
        logger.info(`[Bilhete] Pagamento em duplicidade ${resultado.bilhete._id} estornado; o bilhete bom segue ativo.`);
      } else if (resultado.acao === 'bilhete_ainda_nao_gravado') {
        // Responde erro de propósito: o Stripe reenvia, e na volta o bilhete já existe.
        logger.warn('[Bilhete] charge.refunded antes do checkout.session.completed; o Stripe vai reenviar.');
        return res.status(500).json({ error: 'Bilhete ainda não registrado; tente de novo.' });
      } else if (resultado.acao === 'parcial') {
        logger.info(`[Bilhete] Estorno parcial do pagamento em duplicidade ${resultado.bilhete._id}: nada muda.`);
      }
    }

    if (event.type === 'customer.subscription.deleted') {
      const subscription = event.data.object;
      const user = await User.findOne({ stripeSubscriptionId: subscription.id });
      if (user) {
        user.isPremium = false;
        user.stripeSubscriptionId = null;
        await user.save();
        logger.info(`Premium cancelado para: ${maskEmail(user.email)}`);
      } else {
        logger.warn(`[Webhook] Nenhum usuário encontrado para stripeSubscriptionId: ${subscription.id}`);
      }
    }
  } catch (err) {
    logger.error("[Webhook Processing Error]", err);
    return res.status(500).json({ error: "Erro ao processar evento do webhook." });
  }

  res.json({ received: true });
});

// Status da assinatura
router.get('/status', verifyToken, async (req, res) => {
  const user = await User.findById(req.user.id);
  res.json({
    isPremium: user?.isPremium || false,
    premiumExpiresAt: user?.premiumExpiresAt || null
  });
});

module.exports = router;