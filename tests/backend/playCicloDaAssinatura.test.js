/**
 * Testes: o ciclo de vida inteiro da assinatura pela Google Play, de ponta a
 * ponta, com o simulador do Google (tests/helpers/simuladorPlay.js).
 *
 * tests/backend/playBilling.test.js testa as peças (a tradução da resposta,
 * a rota de compra, cada tipo de aviso isolado, com respostas montadas à
 * mão). Aqui a pergunta é outra: quando a Play manda a SEQUÊNCIA de avisos
 * que manda na vida real (compra, renovação, cancelamento, carência, espera,
 * recuperação, estorno, reassinatura), a conta termina com o acesso certo?
 *
 * Os dois últimos blocos são consertos de 16/11/2026, encontrados ao montar
 * o simulador a partir da documentação do Google:
 *
 * - Reassinar no app antes de vencer gera token NOVO e invalida o antigo. Um
 *   aviso atrasado do token antigo (o CANCELED que veio antes da
 *   reassinatura, reentregue pelo Pub/Sub) cortava o Premium de quem tinha
 *   acabado de pagar: `encerrarPremiumDaPlay` não olhava as outras compras
 *   da Play da mesma conta.
 * - Reassinar pela Play Store depois de vencer gera token novo que o
 *   servidor nunca viu. O aviso PURCHASED caía em "desconhecido": a compra
 *   não era confirmada e o Google a estornava em 3 dias, a menos que a
 *   pessoa abrisse o app nesse meio tempo. O Google manda o token vencido em
 *   `outOfAppPurchaseContext.expiredPurchaseToken` justamente para isso.
 */
const request = require('supertest');
const bcrypt = require('bcrypt');
const db = require('../helpers/db');
const play = require('../../services/playBillingService');
const { criarSimuladorPlay, TIPOS, DIA_MS } = require('../helpers/simuladorPlay');

let app;
let User;
let PlayPurchase;
let sim;

const SEGREDO_RTDN = 'segredo-do-ciclo-da-assinatura';
let contas = 0;

async function contaLogada() {
  contas += 1;
  const email = `ciclo-${contas}@play.test`;
  const senha = 'Conta@12345';
  await User.create({
    email,
    passwordHash: await bcrypt.hash(senha, 10),
    nome: `ciclo${contas}`,
    role: 'user',
    isActive: true,
  });
  const res = await request(app).post('/api/auth/login').send({ email, password: senha });
  return { email, senha, id: res.body.user.id || res.body.user._id };
}

/**
 * O app manda o comprovante ao servidor (POST /api/mobile/verify-google).
 * Entra de novo a cada chamada: o relógio dos testes anda semanas, e o token
 * de acesso vale 15 minutos.
 */
async function appValida(conta, purchaseToken) {
  const login = await request(app).post('/api/auth/login').send({ email: conta.email, password: conta.senha });
  return request(app)
    .post('/api/mobile/verify-google')
    .set('Authorization', `Bearer ${login.body.accessToken}`)
    .send({ purchaseToken });
}

/** Relógio: leva o "agora" do servidor e do simulador para logo depois do vencimento do token. */
function ateOVencimento(purchaseToken) {
  vi.setSystemTime(new Date(Math.max(Date.now(), sim.estado(purchaseToken).expiraEm + 60 * 1000)));
}

/** O Pub/Sub entrega um aviso do simulador na rota de avisos. */
function pubsubEntrega(envelope) {
  return request(app)
    .post(`/api/mobile/notificacoes?s=${encodeURIComponent(SEGREDO_RTDN)}`)
    .send(envelope);
}

async function usuario(conta) {
  return User.findById(conta.id).lean();
}

async function premium(conta) {
  return (await usuario(conta)).isPremium;
}

/** Compra completa pelo app: folha da Play, validação no servidor, aviso PURCHASED. */
async function comprarPeloApp(conta, purchaseToken) {
  const aviso = sim.comprar(purchaseToken);
  const res = await appValida(conta, purchaseToken);
  expect(res.status).toBe(200);
  const entrega = await pubsubEntrega(aviso);
  expect(entrega.status).toBe(200);
}

beforeAll(async () => {
  await db.connect();
  process.env.ANDROID_PACKAGE_NAME = 'com.lorflux.twa';
  process.env.PLAY_RTDN_SECRET = SEGREDO_RTDN;
  app = require('../../server');
  User = require('../../models/User');
  PlayPurchase = require('../../models/PlayPurchase');
  await PlayPurchase.init();
});

afterAll(() => db.closeDatabase());

beforeEach(() => {
  // Só o Date é falso: os timers seguem reais (mongodb-memory-server, supertest).
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-16T12:00:00.000Z'));
  sim = criarSimuladorPlay();
  play.__setApiPlayForTests(sim.api);
});

afterEach(() => {
  play.__setApiPlayForTests(null);
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
describe('o simulador fala o formato do Google', () => {
  it('envelope do Pub/Sub com DeveloperNotification em base64', () => {
    const env = sim.comprar('formato');
    const dev = JSON.parse(Buffer.from(env.message.data, 'base64').toString('utf8'));
    expect(dev).toMatchObject({
      version: '1.0',
      packageName: 'com.lorflux.twa',
      subscriptionNotification: { version: '1.0', notificationType: 4, purchaseToken: 'formato' },
    });
    expect(typeof dev.eventTimeMillis).toBe('string');
    expect(env.message.messageId).toBeTruthy();
    expect(env.subscription).toMatch(/^projects\//);
  });

  it('a tradução do servidor lê o recurso do simulador', () => {
    sim.comprar('traducao');
    const r = play.normalizar(sim.recurso('traducao'));
    expect(r).toMatchObject({ estado: 'SUBSCRIPTION_STATE_ACTIVE', productId: 'premium_mensal', ativa: true, confirmada: false });
  });

  it('aviso de teste do Play Console', async () => {
    const res = await pubsubEntrega(sim.avisoDeTeste());
    expect(res.status).toBe(200);
    expect(res.body.teste).toBe(true);
  });
});

// ---------------------------------------------------------------------------
describe('compra', () => {
  it('compra no app: Premium até a data da Play, compra confirmada UMA vez', async () => {
    const conta = await contaLogada();
    await comprarPeloApp(conta, 'compra-1');

    const u = await usuario(conta);
    expect(u.isPremium).toBe(true);
    expect(new Date(u.premiumExpiresAt).getTime()).toBe(sim.estado('compra-1').expiraEm);
    // a validação do app confirmou; o PURCHASED que chega depois não confirma de novo
    expect(sim.confirmacoes).toHaveLength(1);
    expect(sim.estado('compra-1').confirmada).toBe(true);
  });

  it('o aviso PURCHASED chegando ANTES da validação do app não libera ninguém', async () => {
    const conta = await contaLogada();
    const aviso = sim.comprar('compra-adiantada');
    const res = await pubsubEntrega(aviso);
    expect(res.status).toBe(200);
    expect(res.body.resultado).toBe('desconhecido');
    expect(await premium(conta)).toBe(false);

    // e quando o app valida, vale normalmente
    expect((await appValida(conta, 'compra-adiantada')).status).toBe(200);
    expect(await premium(conta)).toBe(true);
  });

  it('aviso repetido (entrega "pelo menos uma vez") não muda nada', async () => {
    const conta = await contaLogada();
    await comprarPeloApp(conta, 'compra-repetida');
    const antes = await usuario(conta);

    await pubsubEntrega(sim.avisoDe(TIPOS.PURCHASED, 'compra-repetida'));
    await pubsubEntrega(sim.avisoDe(TIPOS.PURCHASED, 'compra-repetida'));

    const depois = await usuario(conta);
    expect(depois.isPremium).toBe(true);
    expect(new Date(depois.premiumExpiresAt).getTime()).toBe(new Date(antes.premiumExpiresAt).getTime());
    expect(sim.confirmacoes).toHaveLength(1);
  });

  it('Google fora do ar no aviso: 503 para o Pub/Sub reentregar, e a reentrega resolve', async () => {
    const conta = await contaLogada();
    await comprarPeloApp(conta, 'compra-reentrega');
    const aviso = sim.renovar('compra-reentrega');

    sim.falhas.consulta = true;
    expect((await pubsubEntrega(aviso)).status).toBe(503);
    expect(await premium(conta)).toBe(true);

    sim.falhas.consulta = false;
    const res = await pubsubEntrega(aviso);
    expect(res.status).toBe(200);
    expect(new Date((await usuario(conta)).premiumExpiresAt).getTime()).toBe(sim.estado('compra-reentrega').expiraEm);
  });
});

// ---------------------------------------------------------------------------
describe('renovação', () => {
  it('cada renovação empurra o prazo para a data nova da Play', async () => {
    const conta = await contaLogada();
    await comprarPeloApp(conta, 'renova-1');
    const primeiro = sim.estado('renova-1').expiraEm;

    expect((await pubsubEntrega(sim.renovar('renova-1'))).body.resultado).toBe('liberado');
    expect((await pubsubEntrega(sim.renovar('renova-1'))).body.resultado).toBe('liberado');

    const u = await usuario(conta);
    expect(u.isPremium).toBe(true);
    expect(new Date(u.premiumExpiresAt).getTime()).toBe(sim.estado('renova-1').expiraEm);
    expect(sim.estado('renova-1').expiraEm).toBe(primeiro + 60 * DIA_MS);
    // renovação não precisa de confirmação
    expect(sim.confirmacoes).toHaveLength(1);

    const registro = await PlayPurchase.findOne({ purchaseToken: 'renova-1' }).lean();
    expect(registro.ultimoPedido).toBe(sim.recurso('renova-1').latestOrderId);
  });
});

// ---------------------------------------------------------------------------
describe('cancelamento', () => {
  it('cancelar mantém o acesso até o fim do período pago, e o vencimento corta', async () => {
    const conta = await contaLogada();
    await comprarPeloApp(conta, 'cancela-1');
    const fimDoPago = sim.estado('cancela-1').expiraEm;

    const cancelou = await pubsubEntrega(sim.cancelar('cancela-1'));
    expect(cancelou.body.resultado).toBe('liberado');
    const u = await usuario(conta);
    expect(u.isPremium).toBe(true);
    expect(new Date(u.premiumExpiresAt).getTime()).toBe(fimDoPago);

    ateOVencimento('cancela-1');
    const venceu = await pubsubEntrega(sim.expirar('cancela-1'));
    expect(venceu.body.resultado).toBe('encerrado');
    expect(await premium(conta)).toBe(false);
  });

  it('desfazer o cancelamento antes de vencer (RESTARTED) segue com acesso', async () => {
    const conta = await contaLogada();
    await comprarPeloApp(conta, 'cancela-restaura');
    await pubsubEntrega(sim.cancelar('cancela-restaura'));

    const res = await pubsubEntrega(sim.restaurar('cancela-restaura'));
    expect(res.body.resultado).toBe('liberado');
    expect(await premium(conta)).toBe(true);

    await pubsubEntrega(sim.renovar('cancela-restaura'));
    expect(new Date((await usuario(conta)).premiumExpiresAt).getTime()).toBe(sim.estado('cancela-restaura').expiraEm);
  });

  it('vencimento não corta quem também paga pelo navegador com prazo maior', async () => {
    const conta = await contaLogada();
    await comprarPeloApp(conta, 'cancela-stripe');
    const prazoStripe = new Date(Date.now() + 90 * DIA_MS);
    await User.findByIdAndUpdate(conta.id, { premiumExpiresAt: prazoStripe });

    await pubsubEntrega(sim.cancelar('cancela-stripe'));
    ateOVencimento('cancela-stripe');
    const res = await pubsubEntrega(sim.expirar('cancela-stripe'));
    expect(res.body.resultado).toBe('mantido_por_outra_fonte');
    expect(await premium(conta)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
describe('período de carência (cobrança recusada, Google ainda tentando)', () => {
  it('na carência o acesso continua e o prazo acompanha a data estendida pela Play', async () => {
    const conta = await contaLogada();
    await comprarPeloApp(conta, 'carencia-1');

    ateOVencimento('carencia-1');
    const res = await pubsubEntrega(sim.entrarEmCarencia('carencia-1'));
    expect(res.status).toBe(200);
    expect(res.body.resultado).toBe('liberado');
    const u = await usuario(conta);
    expect(u.isPremium).toBe(true);
    // o período pago já acabou; quem segura o acesso agora é a data da carência
    expect(new Date(u.premiumExpiresAt).getTime()).toBe(sim.estado('carencia-1').expiraEm);
    expect(new Date(u.premiumExpiresAt).getTime()).toBeGreaterThan(Date.now());

    const registro = await PlayPurchase.findOne({ purchaseToken: 'carencia-1' }).lean();
    expect(registro.estado).toBe('SUBSCRIPTION_STATE_IN_GRACE_PERIOD');
  });

  it('pagou durante a carência (RECOVERED): segue com acesso e prazo novo', async () => {
    const conta = await contaLogada();
    await comprarPeloApp(conta, 'carencia-paga');
    ateOVencimento('carencia-paga');
    await pubsubEntrega(sim.entrarEmCarencia('carencia-paga'));

    const res = await pubsubEntrega(sim.recuperar('carencia-paga'));
    expect(res.body.resultado).toBe('liberado');
    const u = await usuario(conta);
    expect(u.isPremium).toBe(true);
    expect(new Date(u.premiumExpiresAt).getTime()).toBe(sim.estado('carencia-paga').expiraEm);
    expect((await PlayPurchase.findOne({ purchaseToken: 'carencia-paga' }).lean()).estado).toBe('SUBSCRIPTION_STATE_ACTIVE');
  });
});

// ---------------------------------------------------------------------------
describe('conta em espera (carência acabou sem pagamento)', () => {
  it('em espera o acesso CAI, mesmo com o prazo da carência gravado no futuro', async () => {
    const conta = await contaLogada();
    await comprarPeloApp(conta, 'espera-1');
    ateOVencimento('espera-1');
    await pubsubEntrega(sim.entrarEmCarencia('espera-1'));

    ateOVencimento('espera-1');
    const res = await pubsubEntrega(sim.entrarEmEspera('espera-1'));
    expect(res.body.resultado).toBe('encerrado');
    expect(await premium(conta)).toBe(false);
  });

  it('pagou durante a espera (RECOVERED): o acesso volta com o prazo novo', async () => {
    const conta = await contaLogada();
    await comprarPeloApp(conta, 'espera-volta');
    ateOVencimento('espera-volta');
    await pubsubEntrega(sim.entrarEmCarencia('espera-volta'));
    ateOVencimento('espera-volta');
    await pubsubEntrega(sim.entrarEmEspera('espera-volta'));
    expect(await premium(conta)).toBe(false);

    const res = await pubsubEntrega(sim.recuperar('espera-volta'));
    expect(res.body.resultado).toBe('liberado');
    const u = await usuario(conta);
    expect(u.isPremium).toBe(true);
    expect(new Date(u.premiumExpiresAt).getTime()).toBe(sim.estado('espera-volta').expiraEm);
  });

  it('a espera acabou sem pagamento: CANCELED com data passada e depois EXPIRED, acesso segue fora', async () => {
    const conta = await contaLogada();
    await comprarPeloApp(conta, 'espera-perdida');
    ateOVencimento('espera-perdida');
    await pubsubEntrega(sim.entrarEmCarencia('espera-perdida'));
    ateOVencimento('espera-perdida');
    await pubsubEntrega(sim.entrarEmEspera('espera-perdida'));

    expect((await pubsubEntrega(sim.cancelarNaEspera('espera-perdida'))).body.resultado).toBe('encerrado');
    ateOVencimento('espera-perdida');
    expect((await pubsubEntrega(sim.expirar('espera-perdida'))).body.resultado).toBe('encerrado');
    expect(await premium(conta)).toBe(false);
  });

  it('pausa: sem acesso enquanto pausada, de volta ao retomar', async () => {
    const conta = await contaLogada();
    await comprarPeloApp(conta, 'pausa-1');

    ateOVencimento('pausa-1');
    expect((await pubsubEntrega(sim.pausar('pausa-1'))).body.resultado).toBe('encerrado');
    expect(await premium(conta)).toBe(false);

    expect((await pubsubEntrega(sim.recuperar('pausa-1'))).body.resultado).toBe('liberado');
    expect(await premium(conta)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
describe('reembolso e revogação', () => {
  it('estorno corta na hora, mesmo com o período estornado ainda no futuro', async () => {
    const conta = await contaLogada();
    await comprarPeloApp(conta, 'estorno-1');

    const res = await pubsubEntrega(sim.reembolsar('estorno-1'));
    expect(res.status).toBe(200);
    expect(await premium(conta)).toBe(false);
    expect((await PlayPurchase.findOne({ purchaseToken: 'estorno-1' }).lean()).estado).toBe('ESTORNADA');

    // o REVOKED que vem junto não devolve o acesso
    const revogou = await pubsubEntrega(sim.revogar('estorno-1'));
    expect(revogou.status).toBe(200);
    expect(await premium(conta)).toBe(false);
  });

  it('estorno de uma renovação, depois de duas cobranças, também corta', async () => {
    const conta = await contaLogada();
    await comprarPeloApp(conta, 'estorno-renovacao');
    await pubsubEntrega(sim.renovar('estorno-renovacao'));

    await pubsubEntrega(sim.reembolsar('estorno-renovacao'));
    expect(await premium(conta)).toBe(false);
  });

  it('revogação sozinha (chargeback, revoke pelo painel) corta', async () => {
    const conta = await contaLogada();
    await comprarPeloApp(conta, 'revoga-1');
    const res = await pubsubEntrega(sim.revogar('revoga-1'));
    expect(res.body.resultado).toBe('encerrado');
    expect(await premium(conta)).toBe(false);
  });

  it('estorno não corta quem também paga pelo navegador além deste período', async () => {
    const conta = await contaLogada();
    await comprarPeloApp(conta, 'estorno-stripe');
    await User.findByIdAndUpdate(conta.id, { premiumExpiresAt: new Date(Date.now() + 120 * DIA_MS) });

    await pubsubEntrega(sim.reembolsar('estorno-stripe'));
    expect(await premium(conta)).toBe(true);
  });

  it('estorno de comprovante que o servidor nunca viu é ignorado com 200', async () => {
    sim.comprar('estorno-desconhecido');
    const res = await pubsubEntrega(sim.reembolsar('estorno-desconhecido'));
    expect(res.status).toBe(200);
  });
});

// ---------------------------------------------------------------------------
describe('reassinatura no app antes de vencer (token novo, o antigo deixa de valer)', () => {
  it('aviso atrasado do token ANTIGO não corta o Premium pago pelo token novo', async () => {
    const conta = await contaLogada();
    await comprarPeloApp(conta, 'reassina-velho');

    // cancelou; o aviso CANCELED fica no Pub/Sub (atrasado ou reentregue)
    const canceladoAtrasado = sim.cancelar('reassina-velho');

    // e reassinou pelo app antes de vencer: token novo, mesma data, pedido de R$ 0
    sim.reassinarNoApp('reassina-novo', 'reassina-velho');
    expect((await appValida(conta, 'reassina-novo')).status).toBe(200);
    expect(await premium(conta)).toBe(true);
    expect((await PlayPurchase.findOne({ purchaseToken: 'reassina-velho' }).lean()).estado).toBe('SUBSTITUIDA');
    expect((await PlayPurchase.findOne({ purchaseToken: 'reassina-novo' }).lean()).tokenAnterior).toBe('reassina-velho');

    // o aviso antigo chega agora; a Play diz que o token velho não vale mais
    const res = await pubsubEntrega(canceladoAtrasado);
    expect(res.status).toBe(200);
    expect(await premium(conta)).toBe(true);
  });

  it('o EXPIRED do token antigo também não corta', async () => {
    const conta = await contaLogada();
    await comprarPeloApp(conta, 'troca-velho');
    sim.reassinarNoApp('troca-novo', 'troca-velho');
    await appValida(conta, 'troca-novo');

    await pubsubEntrega(sim.avisoDe(TIPOS.EXPIRED, 'troca-velho'));
    expect(await premium(conta)).toBe(true);

    // e quando o token novo vence de verdade, aí sim corta
    ateOVencimento('troca-novo');
    await pubsubEntrega(sim.expirar('troca-novo'));
    expect(await premium(conta)).toBe(false);
  });

  it('o estorno do token antigo não corta o acesso pago pelo token novo', async () => {
    const conta = await contaLogada();
    await comprarPeloApp(conta, 'estorno-velho');
    sim.reassinarNoApp('estorno-novo', 'estorno-velho');
    await appValida(conta, 'estorno-novo');
    // a reassinatura antes de vencer é pedido de R$ 0: só o token novo vale daqui pra frente
    await pubsubEntrega(sim.renovar('estorno-novo'));

    await pubsubEntrega(sim.reembolsar('estorno-velho'));
    expect(await premium(conta)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
describe('reassinatura pela Play Store depois de vencer (compra fora do app)', () => {
  async function vencida(conta, token) {
    await comprarPeloApp(conta, token);
    await pubsubEntrega(sim.cancelar(token));
    ateOVencimento(token);
    await pubsubEntrega(sim.expirar(token));
    expect(await premium(conta)).toBe(false);
  }

  it('o aviso PURCHASED do token novo é amarrado à conta do token vencido, confirmado e libera', async () => {
    const conta = await contaLogada();
    await vencida(conta, 'loja-vencido');
    const confirmacoesAntes = sim.confirmacoes.length;

    const aviso = sim.reassinarPelaLoja('loja-novo', 'loja-vencido');
    const res = await pubsubEntrega(aviso);

    expect(res.status).toBe(200);
    expect(res.body.resultado).toBe('liberado');
    // sem isso o Google estorna em 3 dias
    expect(sim.confirmacoes.length).toBe(confirmacoesAntes + 1);
    expect(sim.estado('loja-novo').confirmada).toBe(true);

    const registro = await PlayPurchase.findOne({ purchaseToken: 'loja-novo' }).lean();
    expect(String(registro.userId)).toBe(String(conta.id));
    expect(registro.confirmada).toBe(true);
    expect(registro.tokenAnterior).toBe('loja-vencido');

    const u = await usuario(conta);
    expect(u.isPremium).toBe(true);
    expect(new Date(u.premiumExpiresAt).getTime()).toBe(sim.estado('loja-novo').expiraEm);
  });

  it('depois disso o app abre e valida o mesmo token: idempotente, mesma conta', async () => {
    const conta = await contaLogada();
    await vencida(conta, 'loja2-vencido');
    await pubsubEntrega(sim.reassinarPelaLoja('loja2-novo', 'loja2-vencido'));

    expect((await appValida(conta, 'loja2-novo')).status).toBe(200);
    expect(await PlayPurchase.countDocuments({ purchaseToken: 'loja2-novo' })).toBe(1);
  });

  it('outra conta não consegue pegar o token novo depois que ele foi amarrado', async () => {
    const dona = await contaLogada();
    const outra = await contaLogada();
    await vencida(dona, 'loja3-vencido');
    await pubsubEntrega(sim.reassinarPelaLoja('loja3-novo', 'loja3-vencido'));

    expect((await appValida(outra, 'loja3-novo')).status).toBe(409);
    expect(await premium(outra)).toBe(false);
  });

  it('token novo apontando um token vencido que o servidor não conhece segue "desconhecido", sem confirmar', async () => {
    sim.comprar('loja-orfao-vencido');
    ateOVencimento('loja-orfao-vencido');
    sim.expirar('loja-orfao-vencido');
    const aviso = sim.reassinarPelaLoja('loja-orfao-novo', 'loja-orfao-vencido');

    const res = await pubsubEntrega(aviso);
    expect(res.status).toBe(200);
    expect(res.body.resultado).toBe('desconhecido');
    expect(sim.confirmacoes).toHaveLength(0);
    expect(await PlayPurchase.findOne({ purchaseToken: 'loja-orfao-novo' })).toBeNull();
  });

  it('Google fora do ar ao olhar um token desconhecido: 503 para reentregar (o prazo de 3 dias corre)', async () => {
    const conta = await contaLogada();
    await vencida(conta, 'loja4-vencido');
    const aviso = sim.reassinarPelaLoja('loja4-novo', 'loja4-vencido');

    sim.falhas.consulta = true;
    expect((await pubsubEntrega(aviso)).status).toBe(503);
    sim.falhas.consulta = false;
    expect((await pubsubEntrega(aviso)).body.resultado).toBe('liberado');
    expect(await premium(conta)).toBe(true);
  });

  it('confirmação falhou na adoção: libera mesmo assim e o próximo aviso tenta de novo', async () => {
    const conta = await contaLogada();
    await vencida(conta, 'loja5-vencido');
    const aviso = sim.reassinarPelaLoja('loja5-novo', 'loja5-vencido');

    sim.falhas.confirmacao = true;
    expect((await pubsubEntrega(aviso)).body.resultado).toBe('liberado');
    expect(await premium(conta)).toBe(true);
    expect((await PlayPurchase.findOne({ purchaseToken: 'loja5-novo' }).lean()).confirmada).toBe(false);

    sim.falhas.confirmacao = false;
    await pubsubEntrega(sim.avisoDe(TIPOS.PURCHASED, 'loja5-novo'));
    expect((await PlayPurchase.findOne({ purchaseToken: 'loja5-novo' }).lean()).confirmada).toBe(true);
  });
});
