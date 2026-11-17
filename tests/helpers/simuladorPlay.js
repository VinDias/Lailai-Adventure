/**
 * Simulador da Google Play para os testes da assinatura (Fase 6, T5).
 *
 * Faz o papel das DUAS pontas do Google que o servidor conversa:
 *
 * - a Google Play Developer API (`purchases.subscriptionsv2.get` e
 *   `purchases.subscriptions.acknowledge`), injetada com
 *   `playBillingService.__setApiPlayForTests(sim.api)`;
 * - o Pub/Sub dos avisos em tempo real (RTDN): cada operação do ciclo de
 *   vida devolve o envelope que o Pub/Sub entregaria em
 *   POST /api/mobile/notificacoes.
 *
 * Os formatos e as transições seguem a documentação do Google, conferida em
 * 16/11/2026:
 *   https://developer.android.com/google/play/billing/rtdn-reference
 *   https://developer.android.com/google/play/billing/lifecycle/subscriptions
 * Em particular:
 *   - carência (grace period): estado IN_GRACE_PERIOD e `expiryTime` NO
 *     FUTURO (o Google estende a data até o fim da carência);
 *   - conta em espera (account hold): estado ON_HOLD e `expiryTime` NO
 *     PASSADO; ao recuperar, volta a ACTIVE com data nova;
 *   - cancelamento: estado CANCELED com a data do fim do período pago
 *     (cancelado na espera, a data já está no passado);
 *   - revogação e estorno com revogação: estado EXPIRED;
 *   - reassinatura pela Play Store depois de vencer: token NOVO, aviso
 *     PURCHASED, sem `linkedPurchaseToken`, com
 *     `outOfAppPurchaseContext.expiredPurchaseToken` apontando o token velho;
 *   - troca de plano ou reassinatura no app antes de vencer: token novo com
 *     `linkedPurchaseToken`, e o token antigo deixa de valer.
 *
 * Tempo: tudo é relativo a `agora()`, que por padrão é Date.now(). Os
 * eventos que na Play só acontecem no fim do período (vencer, carência,
 * espera, pausa) exigem o relógio já nessa data: o teste avança com
 * `vi.setSystemTime`, e o simulador recusa a operação fora de hora.
 */
const DIA_MS = 24 * 60 * 60 * 1000;

const TIPOS = Object.freeze({
  RECOVERED: 1,
  RENEWED: 2,
  CANCELED: 3,
  PURCHASED: 4,
  ON_HOLD: 5,
  IN_GRACE_PERIOD: 6,
  RESTARTED: 7,
  DEFERRED: 9,
  PAUSED: 10,
  PAUSE_SCHEDULE_CHANGED: 11,
  REVOKED: 12,
  EXPIRED: 13,
  PENDING_PURCHASE_CANCELED: 20,
});

function criarSimuladorPlay({
  pacote = 'com.lorflux.twa',
  produto = 'premium_mensal',
  periodoDias = 30,
  carenciaDias = 7,
  agora = () => Date.now(),
} = {}) {
  const assinaturas = new Map();
  const confirmacoes = [];
  let pedidos = 0;
  let mensagens = 0;
  const falhas = { consulta: false, confirmacao: false };

  function novoPedido() {
    pedidos += 1;
    return `GPA.3300-0000-0000-${String(pedidos).padStart(5, '0')}`;
  }

  function exigir(token) {
    const a = assinaturas.get(token);
    if (!a) throw new Error(`simuladorPlay: token ${token} nunca foi comprado`);
    return a;
  }

  /** Envelope do Pub/Sub push, com o DeveloperNotification em base64. */
  function envelope(notificacao) {
    mensagens += 1;
    const developerNotification = {
      version: '1.0',
      packageName: pacote,
      eventTimeMillis: String(agora()),
      ...notificacao,
    };
    return {
      message: {
        data: Buffer.from(JSON.stringify(developerNotification), 'utf8').toString('base64'),
        messageId: String(1360000000 + mensagens),
        publishTime: new Date(agora()).toISOString(),
        attributes: {},
      },
      subscription: 'projects/lorflux/subscriptions/play-rtdn-push',
    };
  }

  function aviso(tipo, token) {
    return envelope({ subscriptionNotification: { version: '1.0', notificationType: tipo, purchaseToken: token } });
  }

  // Trava de realismo: estes eventos só acontecem depois da data de
  // vencimento. Sem ela, um teste podia pôr a carência no meio do mês pago,
  // coisa que a Play nunca faz, e tirar conclusão errada do servidor.
  function exigirQueVenceu(token, acao) {
    const a = exigir(token);
    if (agora() < a.expiraEm) {
      throw new Error(`simuladorPlay: não dá para ${acao} antes de ${new Date(a.expiraEm).toISOString()}; avance o relógio`);
    }
    return a;
  }

  function mudar(token, campos, tipo) {
    const a = exigir(token);
    Object.assign(a, campos);
    return aviso(tipo, token);
  }

  /** Recurso `SubscriptionPurchaseV2` como a API devolve. */
  function recurso(token) {
    const a = exigir(token);
    const r = {
      kind: 'androidpublisher#subscriptionPurchaseV2',
      regionCode: 'BR',
      startTime: new Date(a.inicio).toISOString(),
      subscriptionState: a.estado,
      latestOrderId: a.pedidos[a.pedidos.length - 1],
      acknowledgementState: a.confirmada ? 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED' : 'ACKNOWLEDGEMENT_STATE_PENDING',
      lineItems: [{
        productId: produto,
        expiryTime: new Date(a.expiraEm).toISOString(),
        autoRenewingPlan: { autoRenewEnabled: a.renovaSozinha },
        offerDetails: { basePlanId: 'mensal' },
      }],
    };
    if (a.tokenAnterior) r.linkedPurchaseToken = a.tokenAnterior;
    // Só aparece enquanto a reassinatura feita fora do app não foi confirmada.
    if (a.tokenExpirado && !a.confirmada) {
      r.outOfAppPurchaseContext = { expiredPurchaseToken: a.tokenExpirado };
    }
    return r;
  }

  const api = {
    purchases: {
      subscriptionsv2: {
        get: async ({ packageName, token }) => {
          if (falhas.consulta) throw new Error('simuladorPlay: Google indisponível');
          if (packageName !== pacote) throw Object.assign(new Error('pacote errado'), { code: 404 });
          if (!assinaturas.has(token)) {
            throw Object.assign(new Error('The purchase token does not match the package name.'), { code: 400 });
          }
          return { data: recurso(token) };
        },
      },
      subscriptions: {
        acknowledge: async ({ packageName, subscriptionId, token }) => {
          confirmacoes.push({ packageName, subscriptionId, token });
          if (falhas.confirmacao) throw new Error('simuladorPlay: falha ao confirmar');
          const a = exigir(token);
          if (subscriptionId !== produto) throw Object.assign(new Error('produto errado'), { code: 400 });
          a.confirmada = true;
        },
      },
    },
  };

  function nova(token, extras = {}) {
    if (assinaturas.has(token)) throw new Error(`simuladorPlay: token ${token} já existe`);
    assinaturas.set(token, {
      inicio: agora(),
      estado: 'SUBSCRIPTION_STATE_ACTIVE',
      expiraEm: agora() + periodoDias * DIA_MS,
      confirmada: false,
      renovaSozinha: true,
      pedidos: [novoPedido()],
      tokenAnterior: null,
      tokenExpirado: null,
      ...extras,
    });
  }

  return {
    TIPOS,
    api,
    confirmacoes,
    falhas,
    recurso,
    estado: (token) => ({ ...exigir(token) }),

    // ---- compra -----------------------------------------------------------
    /** Compra nova dentro do app. Devolve o aviso PURCHASED. */
    comprar(token) {
      nova(token);
      return aviso(TIPOS.PURCHASED, token);
    },

    /**
     * Troca de plano ou reassinatura DENTRO do app antes de vencer: token
     * novo com `linkedPurchaseToken`; o antigo deixa de valer. Reassinar o
     * mesmo plano antes de vencer gera pedido de R$ 0 e mantém a data.
     */
    reassinarNoApp(tokenNovo, tokenAntigo) {
      const antiga = exigir(tokenAntigo);
      nova(tokenNovo, { tokenAnterior: tokenAntigo, expiraEm: antiga.expiraEm });
      antiga.estado = 'SUBSCRIPTION_STATE_EXPIRED';
      antiga.renovaSozinha = false;
      return aviso(TIPOS.PURCHASED, tokenNovo);
    },

    /** Reassinatura pela Play Store depois de vencer: compra feita fora do app. */
    reassinarPelaLoja(tokenNovo, tokenVencido) {
      const vencida = exigir(tokenVencido);
      if (vencida.expiraEm > agora()) throw new Error('simuladorPlay: só reassina pela loja o que já venceu');
      nova(tokenNovo, { tokenExpirado: tokenVencido });
      return aviso(TIPOS.PURCHASED, tokenNovo);
    },

    // ---- ciclo normal -----------------------------------------------------
    renovar(token) {
      const a = exigir(token);
      a.pedidos.push(novoPedido());
      return mudar(token, {
        estado: 'SUBSCRIPTION_STATE_ACTIVE',
        expiraEm: Math.max(a.expiraEm, agora()) + periodoDias * DIA_MS,
      }, TIPOS.RENEWED);
    },

    /** Cancelamento pelo usuário: o acesso vai até o fim do período pago. */
    cancelar(token) {
      return mudar(token, { estado: 'SUBSCRIPTION_STATE_CANCELED', renovaSozinha: false }, TIPOS.CANCELED);
    },

    /** Desfez o cancelamento antes de vencer (Play > Assinaturas > Restaurar). */
    restaurar(token) {
      return mudar(token, { estado: 'SUBSCRIPTION_STATE_ACTIVE', renovaSozinha: true }, TIPOS.RESTARTED);
    },

    /** Chegou o fim do período (só depois da data: o teste avança o relógio). */
    expirar(token) {
      exigirQueVenceu(token, 'expirar');
      return mudar(token, { estado: 'SUBSCRIPTION_STATE_EXPIRED' }, TIPOS.EXPIRED);
    },

    // ---- cobrança recusada ------------------------------------------------
    /**
     * Renovação recusada na data de renovação: entra na carência e o Google
     * estende a data até o fim dela. A carência só começa quando o período
     * pago acaba, por isso exige o relógio na data de renovação.
     */
    entrarEmCarencia(token) {
      const a = exigirQueVenceu(token, 'entrar em carência');
      return mudar(token, {
        estado: 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD',
        dataDeRenovacao: a.expiraEm,
        expiraEm: a.expiraEm + carenciaDias * DIA_MS,
      }, TIPOS.IN_GRACE_PERIOD);
    },

    /** Carência acabou sem pagamento: conta em espera, data no passado. */
    entrarEmEspera(token) {
      const a = exigirQueVenceu(token, 'entrar em espera');
      if (a.estado !== 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD') {
        throw new Error('simuladorPlay: a espera vem depois da carência');
      }
      return mudar(token, { estado: 'SUBSCRIPTION_STATE_ON_HOLD' }, TIPOS.ON_HOLD);
    },

    /** Pagamento acertado (na carência ou na espera), ou pausa retomada. */
    recuperar(token) {
      const a = exigir(token);
      a.pedidos.push(novoPedido());
      return mudar(token, {
        estado: 'SUBSCRIPTION_STATE_ACTIVE',
        // Na carência a data de renovação não muda; na espera e na pausa
        // o período recomeça no dia do pagamento.
        expiraEm: a.estado === 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD'
          ? a.dataDeRenovacao + periodoDias * DIA_MS
          : agora() + periodoDias * DIA_MS,
      }, TIPOS.RECOVERED);
    },

    /** Espera acabou sem pagamento: cancelada com data no passado. */
    cancelarNaEspera(token) {
      return mudar(token, { estado: 'SUBSCRIPTION_STATE_CANCELED', renovaSozinha: false }, TIPOS.CANCELED);
    },

    // ---- pausa ------------------------------------------------------------
    /** A pausa só começa quando o período pago acaba. */
    pausar(token) {
      exigirQueVenceu(token, 'pausar');
      return mudar(token, { estado: 'SUBSCRIPTION_STATE_PAUSED' }, TIPOS.PAUSED);
    },

    // ---- dinheiro devolvido ----------------------------------------------
    /**
     * Estorno com remoção do acesso (painel da Play ou chargeback). Devolve o
     * aviso de compra anulada; o REVOKED que costuma vir junto é `revogar`.
     */
    reembolsar(token, { orderId } = {}) {
      const a = exigir(token);
      a.estado = 'SUBSCRIPTION_STATE_EXPIRED';
      a.renovaSozinha = false;
      return envelope({
        voidedPurchaseNotification: {
          purchaseToken: token,
          orderId: orderId || a.pedidos[a.pedidos.length - 1],
          productType: 1,
          refundType: 1,
        },
      });
    },

    revogar(token) {
      return mudar(token, { estado: 'SUBSCRIPTION_STATE_EXPIRED', renovaSozinha: false }, TIPOS.REVOKED);
    },

    /** Aviso repetido (o Pub/Sub entrega "pelo menos uma vez"). */
    avisoDe(tipo, token) {
      return aviso(tipo, token);
    },

    /** Botão "Enviar notificação de teste" do Play Console. */
    avisoDeTeste() {
      return envelope({ testNotification: { version: '1.0' } });
    },
  };
}

module.exports = { criarSimuladorPlay, TIPOS, DIA_MS };
