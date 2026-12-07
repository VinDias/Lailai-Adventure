/**
 * Bilhete de Cinema (Fase 7, frente C): compra avulsa de uma obra fechada,
 * só no site. Regras combinadas com o cliente em 21 e 22/10/2026 e na
 * proposta de 19/11/2026:
 *
 * - SÓ OBRA FECHADA (`Series.isFechada`) e com preço definido por obra
 *   (`bilhetePrecoCents`, no painel). Obra em andamento não vende bilhete.
 * - É um BILHETE, não uma posse: o acesso vale enquanto a obra estiver no
 *   catálogo. A porta de autorização (utils/autorizacaoConteudo.js) confere a
 *   publicação antes do bilhete, então despublicar a obra corta o acesso de
 *   todos e republicar devolve, sem mexer nos bilhetes.
 * - OBRA LICENCIADA tem `licencaAte`; 15 dias antes, quem comprou o bilhete é
 *   avisado por e-mail, uma vez (`avisarSaidasProximas`). Obra "Lorflux
 *   Original" (`isOriginal`) não sai do catálogo e não tem data de saída.
 *   Quem tira a obra do ar continua sendo o administrador: este serviço NÃO
 *   despublica sozinho.
 * - REPASSE de 80% ao autor, congelado no registro (mesma regra do Super
 *   Reader, services/superReaderService.js). Entra no relatório de repasse
 *   (services/royaltyReportService.js), separado do pool mensal.
 * - Pagamento: Stripe Checkout `mode: 'payment'`, só em BRL. O bilhete só é
 *   gravado no webhook (`registrarCompra`), nunca ao criar a sessão.
 *
 * ESTORNO AUTOMÁTICO (decisão do cliente em 30/11/2026): quando o estorno é
 * feito no painel do Stripe, o webhook `charge.refunded` chama
 * `revogarPorEstorno`, que bloqueia o acesso daquela compra sozinho e a tira do
 * repasse. QUALQUER estorno, parcial ou total, revoga (decisão do cliente em
 * 07/12/2026; antes só o total revogava). Exceção: o pagamento em duplicidade
 * (status 'duplicado') nunca mexe no bilhete bom. O evento precisa estar
 * habilitado no endpoint do Stripe
 * (scripts/verificarWebhookStripe.js confere), como aconteceu com o
 * `invoice.paid` (REGRESSOES.md 22/10/2026).
 */
const mongoose = require('mongoose');
const Series = require('../models/Series');
const Episode = require('../models/Episode');
const BilheteCinema = require('../models/BilheteCinema');
const User = require('../models/User');
const logger = require('../utils/logger');
const { serieVisivelPara } = require('../utils/parentalFilter');
const { assinaturaAtivaDoUsuario } = require('../utils/assinatura');

const PRECO_MINIMO_CENTS = 100;     // R$ 1,00
const PRECO_MAXIMO_CENTS = 50000;   // R$ 500,00
const PERCENTUAL_DO_AUTOR = 80;
const DIAS_DE_AVISO = 15;
const DIA_MS = 24 * 60 * 60 * 1000;

function erro(status, mensagem) {
  const e = new Error(mensagem);
  e.status = status;
  return e;
}

// ─── Stripe (lazy, com a mesma porta de testes do Super Reader) ────────────
let stripeInstance = null;
let testStripe = null;
function getStripe() {
  if (testStripe) return testStripe;
  if (stripeInstance) return stripeInstance;
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error('STRIPE_SECRET_KEY não configurada — não é possível criar a sessão do bilhete.');
  stripeInstance = require('stripe')(key);
  return stripeInstance;
}
function __setStripeForTests(fake) {
  if (process.env.NODE_ENV !== 'test') throw new Error('__setStripeForTests só pode ser usado em NODE_ENV=test');
  testStripe = fake;
}

// ─── configuração da obra (painel do admin) ────────────────────────────────

const CAMPOS_DO_BILHETE = ['isFechada', 'bilhetePrecoCents', 'isOriginal', 'licencaAte'];

/**
 * Confere os campos de bilhete de uma edição de obra pelo painel do admin e
 * devolve os `updates` prontos. Olha o estado FINAL (o que já está salvo mais
 * o que está chegando), porque as regras cruzam os campos:
 *  - preço só em obra FECHADA; preço em centavos inteiros, de R$ 1 a R$ 500;
 *  - Lorflux Original não tem data de saída;
 *  - mudar a data de saída reabre o aviso de 15 dias.
 * Lança 400 com mensagem clara, 404 se a obra não existe.
 */
async function validarEdicaoDaObra(seriesId, updates) {
  const toca = CAMPOS_DO_BILHETE.some(c => Object.prototype.hasOwnProperty.call(updates, c));
  if (!toca) return updates;

  let atual;
  try {
    atual = await Series.findById(seriesId).select(CAMPOS_DO_BILHETE.join(' ')).lean();
  } catch (e) {
    if (e.name === 'CastError') throw erro(404, 'Série não encontrada.');
    throw e;
  }
  if (!atual) throw erro(404, 'Série não encontrada.');

  const limpo = { ...updates };
  for (const c of ['isFechada', 'isOriginal']) {
    if (c in limpo && typeof limpo[c] !== 'boolean') throw erro(400, `${c} deve ser verdadeiro ou falso.`);
  }
  if ('bilhetePrecoCents' in limpo) {
    const v = limpo.bilhetePrecoCents;
    if (v === '' || v === null) limpo.bilhetePrecoCents = null;
    else if (!Number.isInteger(v) || v < PRECO_MINIMO_CENTS || v > PRECO_MAXIMO_CENTS) {
      throw erro(400, `O preço do bilhete deve ser um valor inteiro em centavos, de ${PRECO_MINIMO_CENTS} a ${PRECO_MAXIMO_CENTS}.`);
    }
  }
  if ('licencaAte' in limpo) {
    const v = limpo.licencaAte;
    if (v === '' || v === null) limpo.licencaAte = null;
    else {
      const d = new Date(v);
      if (Number.isNaN(d.getTime())) throw erro(400, 'licencaAte deve ser uma data válida.');
      limpo.licencaAte = d;
    }
    // Data nova, aviso novo.
    limpo.avisoSaidaEnviadoEm = null;
  }

  const final = { ...atual, ...limpo };
  if (final.bilhetePrecoCents != null && final.isFechada !== true) {
    throw erro(400, 'Só obra fechada (completa) pode vender bilhete. Marque a obra como fechada ou tire o preço.');
  }
  if (final.isOriginal === true && final.licencaAte) {
    throw erro(400, 'Obra Lorflux Original não sai do catálogo: tire a data de saída ou o selo.');
  }
  return limpo;
}

// ─── compra ────────────────────────────────────────────────────────────────

/** A obra tem algo pago que o bilhete libere? (obra paga ou algum capítulo pago) */
async function temConteudoPago(serie) {
  if (serie.isPremium === true) return true;
  return !!(await Episode.exists({ seriesId: serie._id, status: 'published', isPremium: true }));
}

/**
 * Cria a sessão de checkout do bilhete. Valida tudo antes de tocar no Stripe.
 * Erros com `.status` (400, 404, 409), como o Super Reader.
 */
async function criarSessaoDeCompra({ userId, role, seriesId }) {
  if (!mongoose.Types.ObjectId.isValid(seriesId)) throw erro(400, 'seriesId inválido.');
  const series = await Series.findById(seriesId);
  // Obra invisível pelo filtro parental ou fora do catálogo: mesmo 404, nunca
  // confirma que existe.
  if (!series || !series.isPublished || !(await serieVisivelPara({ id: userId, role }, series))) {
    throw erro(404, 'Série não encontrada.');
  }
  if (series.isFechada !== true) throw erro(400, 'Esta obra ainda está em andamento: o bilhete só vale para obra fechada.');
  if (!Number.isInteger(series.bilhetePrecoCents) || series.bilhetePrecoCents <= 0) {
    throw erro(400, 'Esta obra não vende bilhete.');
  }
  if (!series.channelId) throw erro(400, 'Série sem canal vinculado.');
  if (!(await temConteudoPago(series))) throw erro(400, 'Esta obra não tem capítulos pagos: não há o que comprar.');

  if (await BilheteCinema.exists({ userId, seriesId: series._id, status: 'ativo' })) {
    throw erro(409, 'Você já tem o bilhete desta obra.');
  }
  if (await assinaturaAtivaDoUsuario(userId)) {
    throw erro(409, 'Sua assinatura já dá acesso a esta obra.');
  }

  const stripe = getStripe();
  const metadata = {
    tipo: 'bilhete_cinema',
    userId: String(userId),
    seriesId: String(series._id),
    channelId: String(series.channelId),
  };
  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    payment_method_types: ['card'],
    line_items: [{
      price_data: {
        currency: 'brl',
        unit_amount: series.bilhetePrecoCents,
        product_data: { name: `Bilhete de Cinema — ${series.title}` },
      },
      quantity: 1,
    }],
    metadata,
    // O mesmo metadata no pagamento: um estorno futuro chega pelo
    // payment_intent/charge e precisa achar o bilhete.
    payment_intent_data: { metadata },
    success_url: `${process.env.FRONTEND_URL}/?bilhete=success`,
    cancel_url: `${process.env.FRONTEND_URL}/?bilhete=cancelled`,
  });
  return { url: session.url };
}

/**
 * Grava o bilhete a partir da sessão do webhook. O valor SEMPRE vem de
 * `session.amount_total` (o que foi pago), nunca do metadata. Upsert por
 * `stripeSessionId` com `$setOnInsert`: o Stripe reenvia webhooks e isso nunca
 * duplica nem reescreve (idêntico ao Super Reader).
 */
async function registrarCompra(session) {
  if (!session || !session.metadata || session.metadata.tipo !== 'bilhete_cinema') {
    throw new Error('registrarCompra chamado para uma sessão que não é de Bilhete de Cinema.');
  }
  const { userId, seriesId, channelId } = session.metadata;
  const amountCents = session.amount_total;
  const authorShareCents = Math.round(amountCents * PERCENTUAL_DO_AUTOR / 100);
  const platformShareCents = amountCents - authorShareCents;
  const agora = new Date();
  const period = `${agora.getUTCFullYear()}-${String(agora.getUTCMonth() + 1).padStart(2, '0')}`;
  const paymentIntent = typeof session.payment_intent === 'string' ? session.payment_intent : (session.payment_intent?.id ?? null);

  const dados = {
    userId, seriesId, channelId, amountCents, currency: 'brl',
    authorShareCents, platformShareCents,
    stripeSessionId: session.id, stripePaymentIntentId: paymentIntent, period,
  };
  const gravar = (extra = {}) => BilheteCinema.findOneAndUpdate(
    { stripeSessionId: session.id },
    { $setOnInsert: { ...dados, ...extra } },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
  // Outro bilhete ATIVO da mesma pessoa e obra (de outra sessão)?
  const outroAtivo = () => BilheteCinema.findOne({ userId, seriesId, status: 'ativo', stripeSessionId: { $ne: session.id } }).select('_id').lean();
  // Segundo pagamento da mesma obra: NÃO vira acesso nem repasse, mas também não
  // some. Fica gravado como 'duplicado' com o pagamento a devolver, e o erro no
  // log chama atenção (o estorno é feito no painel do Stripe).
  const gravarDuplicado = async (original) => {
    const dup = await gravar({
      status: 'duplicado',
      duplicadoDe: original._id,
      motivoRevogacao: `duplicado: o bilhete desta obra ja existia (${original._id}); estornar o pagamento ${paymentIntent || session.id} (R$ ${(amountCents / 100).toFixed(2)}) no Stripe`.slice(0, 200),
    });
    logger.error(`[Bilhete] COMPRA EM DUPLICIDADE: sessão ${session.id}, pagamento ${paymentIntent}, ${amountCents} centavos. O leitor já tinha o bilhete ${original._id}. ESTORNAR este pagamento no painel do Stripe.`);
    return dup;
  };

  try {
    const original = await outroAtivo();
    if (original) return await gravarDuplicado(original);
    return await gravar();
  } catch (err) {
    if (err.code === 11000) {
      const existente = await BilheteCinema.findOne({ stripeSessionId: session.id });
      if (existente) return existente;
      // Perdeu a corrida para o índice único de bilhete ativo: o outro webhook gravou primeiro.
      const original = await outroAtivo();
      if (original) return gravarDuplicado(original);
    }
    throw err;
  }
}

/**
 * Núcleo do estorno (ver o topo do arquivo). Tira o acesso do bilhete e o tira
 * do repasse (`status: 'revogado'` fica fora da soma do relatório). Idempotente.
 * Procura por sessão do Stripe ou pelo payment_intent. Devolve o bilhete, ou
 * null se não existe.
 */
async function revogarBilhete({ stripeSessionId, stripePaymentIntentId, motivo = 'estorno' }) {
  const filtro = stripeSessionId ? { stripeSessionId } : stripePaymentIntentId ? { stripePaymentIntentId } : null;
  if (!filtro) throw erro(400, 'Informe a sessão ou o pagamento do Stripe.');
  return BilheteCinema.findOneAndUpdate(
    { ...filtro, status: 'ativo' },
    { $set: { status: 'revogado', revogadoEm: new Date(), motivoRevogacao: String(motivo).slice(0, 200) } },
    { new: true },
  ).then(async (revogado) => revogado || BilheteCinema.findOne(filtro));
}

/**
 * Trata o objeto `charge` de um evento `charge.refunded` do Stripe.
 * Devolve { acao, bilhete }:
 * - 'revogado': estorno (parcial ou total) de um bilhete ativo; acesso bloqueado agora.
 * - 'ja_revogado': reenvio do mesmo evento (ou outro estorno do mesmo pagamento); nada muda.
 * - 'parcial': estorno PARCIAL do pagamento em duplicidade; só o devolvido
 *   inteiro é marcado, e o bilhete bom segue ativo.
 * - 'duplicado_estornado': estorno total do pagamento em duplicidade (status
 *   'duplicado'); só registra, o bilhete bom segue ativo.
 * - 'sem_bilhete': a cobrança não é de um bilhete (Premium, Super Reader, outra).
 * - 'bilhete_ainda_nao_gravado': a cobrança é de bilhete (metadata) mas o
 *   `checkout.session.completed` ainda não chegou; quem chama responde 500 para
 *   o Stripe reenviar depois, senão o bilhete nasceria ativo já estornado.
 */
async function revogarPorEstorno(charge) {
  const pi = typeof charge?.payment_intent === 'string' ? charge.payment_intent : (charge?.payment_intent?.id ?? null);
  if (!pi) return { acao: 'sem_bilhete', bilhete: null };

  const existente = await BilheteCinema.findOne({ stripePaymentIntentId: pi });
  if (!existente) {
    return { acao: charge.metadata?.tipo === 'bilhete_cinema' ? 'bilhete_ainda_nao_gravado' : 'sem_bilhete', bilhete: null };
  }
  const total = charge.refunded === true || (Number.isFinite(charge.amount) && charge.amount > 0 && charge.amount_refunded >= charge.amount);
  if (existente.status === 'duplicado') {
    if (!total) return { acao: 'parcial', bilhete: existente };
    // O pagamento em duplicidade foi devolvido: so registra. O bilhete bom nao muda.
    if (existente.estornadoEm) return { acao: 'duplicado_estornado', bilhete: existente };
    const feito = await BilheteCinema.findOneAndUpdate(
      { _id: existente._id, estornadoEm: null },
      { $set: { estornadoEm: new Date() } },
      { new: true },
    );
    return { acao: 'duplicado_estornado', bilhete: feito || existente };
  }
  if (existente.status === 'revogado') return { acao: 'ja_revogado', bilhete: existente };

  const bilhete = await revogarBilhete({ stripePaymentIntentId: pi, motivo: `estorno no Stripe (${charge.id || 'charge'})` });
  return { acao: 'revogado', bilhete };
}

// ─── saída do catálogo: aviso de 15 dias ───────────────────────────────────

/**
 * Obras licenciadas que saem em até 15 dias: avisa por e-mail quem tem o
 * bilhete (aviso de serviço, não é marketing: não depende do consentimento de
 * novidades). Uma vez por data de saída: a obra é "reivindicada" antes de
 * enviar (`avisoSaidaEnviadoEm`), então duas varreduras ao mesmo tempo ou o
 * reinício do servidor não repetem o e-mail. Se NENHUM envio deu certo, a
 * reivindicação é desfeita e a próxima varredura tenta de novo. Não
 * despublica nada. Original (`isOriginal`) nunca entra.
 */
async function avisarSaidasProximas(agora = new Date()) {
  const limite = new Date(agora.getTime() + DIAS_DE_AVISO * DIA_MS);
  const obras = await Series.find({
    isPublished: true,
    isOriginal: { $ne: true },
    licencaAte: { $ne: null, $gt: agora, $lte: limite },
    avisoSaidaEnviadoEm: null,
  }).select('title licencaAte').lean();

  const emails = require('./emailService');
  const resumo = [];
  for (const obra of obras) {
    const reivindicada = await Series.findOneAndUpdate(
      { _id: obra._id, avisoSaidaEnviadoEm: null },
      { $set: { avisoSaidaEnviadoEm: agora } },
      { new: false },
    );
    if (!reivindicada) continue; // outra varredura chegou primeiro

    const bilhetes = await BilheteCinema.find({ seriesId: obra._id, status: 'ativo', userId: { $ne: null } }).select('userId').lean();
    const donos = await User.find({ _id: { $in: bilhetes.map(b => b.userId) }, isActive: { $ne: false } }).select('email nome').lean();
    let enviados = 0;
    let falhas = 0;
    for (const dono of donos) {
      try {
        await emails.sendAvisoSaidaDeObra(dono, { titulo: obra.title, saidaEm: obra.licencaAte });
        enviados++;
      } catch (e) {
        falhas++;
        logger.error(`[Bilhete] Aviso de saída da obra ${obra._id} não enviado a um comprador`, e && e.message);
      }
    }
    if (enviados === 0 && falhas > 0) {
      await Series.updateOne({ _id: obra._id }, { $set: { avisoSaidaEnviadoEm: null } });
    }
    resumo.push({ seriesId: String(obra._id), titulo: obra.title, compradores: donos.length, enviados, falhas });
  }
  return resumo;
}

const INTERVALO_DO_AVISO_MS = 6 * 60 * 60 * 1000;
let timerAviso = null;
function iniciarAvisoDeSaida() {
  if (process.env.NODE_ENV === 'test') return;
  if (timerAviso) return;
  const rodar = () => avisarSaidasProximas().catch(e => logger.error('[Bilhete] Varredura do aviso de saída falhou', e && e.message));
  timerAviso = setInterval(rodar, INTERVALO_DO_AVISO_MS);
  if (typeof timerAviso.unref === 'function') timerAviso.unref();
  rodar();
}

// ─── o que o leitor vê ─────────────────────────────────────────────────────

/** Bilhetes ativos da pessoa, com a data de saída e se o aviso dos 15 dias já vale. */
async function bilhetesDoUsuario(userId, agora = new Date()) {
  const bilhetes = await BilheteCinema.find({ userId, status: 'ativo' }).sort({ createdAt: -1 }).select('seriesId amountCents createdAt').populate('seriesId', 'title cover_image isPublished isOriginal licencaAte').lean();
  return bilhetes.filter(b => b.seriesId).map(b => {
    const s = b.seriesId;
    const saida = !s.isOriginal && s.licencaAte ? new Date(s.licencaAte) : null;
    const dias = saida ? Math.ceil((saida.getTime() - agora.getTime()) / DIA_MS) : null;
    return {
      seriesId: String(s._id),
      title: s.title,
      cover_image: s.cover_image,
      noCatalogo: s.isPublished === true,
      amountCents: b.amountCents,
      compradoEm: b.createdAt,
      saiDoCatalogoEm: saida,
      avisoDeSaida: dias !== null && dias >= 0 && dias <= DIAS_DE_AVISO,
    };
  });
}

module.exports = {
  PRECO_MINIMO_CENTS, PRECO_MAXIMO_CENTS, PERCENTUAL_DO_AUTOR, DIAS_DE_AVISO,
  CAMPOS_DO_BILHETE,
  validarEdicaoDaObra,
  criarSessaoDeCompra,
  registrarCompra,
  revogarBilhete,
  revogarPorEstorno,
  avisarSaidasProximas,
  iniciarAvisoDeSaida,
  bilhetesDoUsuario,
  __setStripeForTests,
};
