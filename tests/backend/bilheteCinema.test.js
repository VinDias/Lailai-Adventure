/**
 * Fase 7, frente C: Bilhete de Cinema (compra avulsa de obra fechada, só no
 * site). services/bilheteService.js, routes/bilhete.js, o ramo
 * 'bilhete_cinema' do webhook (routes/payment.js) e a porta de autorização
 * (utils/autorizacaoConteudo.js).
 *
 * Stripe SIMULADO: a criação da sessão usa um Stripe falso (o pedido que sairia
 * é capturado e conferido) e o webhook é assinado de verdade com um segredo de
 * teste, pelo mesmo caminho do Stripe real. Nenhum pedido sai desta máquina.
 *
 * O QUE ESTE ARQUIVO GARANTE (C1 a C4 e C6)
 * - C1: preço por obra no painel (só obra FECHADA, centavos inteiros, só
 *   admin); a sessão de checkout sai com o valor da obra, em BRL, para o
 *   usuário do TOKEN; recusas com mensagem (em andamento, sem preço, fora do
 *   catálogo, sem capítulo pago, já tem bilhete, já assina);
 * - webhook: assinatura obrigatória, só pago, idempotente, valor vindo do
 *   que foi pago e não do metadata;
 * - entrega: antes da compra 403 com a oferta; depois, o conteúdo; outro
 *   usuário continua sem acesso;
 * - C2: o acesso vale enquanto a obra estiver no catálogo (despublicar corta,
 *   republicar devolve) e o aviso de 15 dias sai uma vez, só para obra
 *   licenciada e para quem comprou;
 * - C3: o selo Lorflux Original é gravado e uma Original não tem data de saída;
 * - C4: 80% ao autor congelado, no relatório e no CSV; bilhete revogado sai do
 *   repasse e do acesso (gancho do estorno);
 * - LGPD: exportação inclui os bilhetes e a exclusão da conta anonimiza.
 *
 * O QUE NÃO GARANTE: o Stripe de verdade, a tela (tests/frontend/bilhete*.test.tsx)
 * e o texto dos Termos de Uso (C5, depende do cliente).
 */
const request = require('supertest');
const bcrypt = require('bcrypt');
const mongoose = require('mongoose');
const db = require('../helpers/db');
const auth = require('../helpers/auth');

const stripeTestUtil = require('stripe')('sk_test_dummy_key_apenas_para_assinar_webhooks_em_teste');
const SEGREDO = 'whsec_test_bilhete_cinema';

let app, Series, Episode, Channel, User, BilheteCinema, bilhete, emails;
let segredoOriginal;
let pedidos; // sessões que o Stripe falso recebeu

beforeAll(async () => {
  segredoOriginal = process.env.STRIPE_WEBHOOK_SECRET;
  process.env.STRIPE_WEBHOOK_SECRET = SEGREDO;
  process.env.FRONTEND_URL = 'https://www.lorflux.test';
  await db.connect();
  app = require('../../server');
  Series = require('../../models/Series');
  Episode = require('../../models/Episode');
  Channel = require('../../models/Channel');
  User = require('../../models/User');
  BilheteCinema = require('../../models/BilheteCinema');
  bilhete = require('../../services/bilheteService');
  emails = require('../../services/emailService');
  await auth.createUsers(app);
});
afterAll(async () => {
  process.env.STRIPE_WEBHOOK_SECRET = segredoOriginal;
  bilhete.__setStripeForTests(null);
  emails.__setSenderForTests(null);
  await db.closeDatabase();
});

let n = 0;
beforeEach(() => {
  pedidos = [];
  bilhete.__setStripeForTests({
    checkout: { sessions: { create: async (p) => { pedidos.push(p); return { id: `cs_test_fake_${++n}`, url: `https://checkout.stripe.test/${n}` }; } } },
  });
});

const com = (req, token) => (token ? req.set('Authorization', `Bearer ${token}`) : req);
const admin = () => auth.getToken('admin');

async function criarLeitor() {
  n += 1;
  const email = `leitor-bilhete-${n}-${Date.now()}@lorflux.test`;
  const user = await User.create({ email, passwordHash: await bcrypt.hash('Senha@123', 4), nome: `Leitor ${n}`, role: 'user', isActive: true });
  const login = await request(app).post('/api/auth/login').send({ email, password: 'Senha@123' });
  return { id: String(user._id), token: login.body.accessToken, email };
}

/** Obra fechada, paga, com 2 capítulos e preço de R$ 6,50, no ar. */
async function criarObra(extra = {}) {
  n += 1;
  const dono = await User.create({ email: `autor-bilhete-${n}-${Date.now()}@lorflux.test`, passwordHash: 'x', nome: 'Autor', role: 'user' });
  const canal = await Channel.create({ ownerId: dono._id, name: `Canal Bilhete ${n} ${Date.now()}` });
  const serie = await Series.create({
    title: `Obra Bilhete ${n}`, genre: 'Drama', content_type: 'hiqua', isPublished: true, content_rating: 'teen',
    isPremium: true, isFechada: true, bilhetePrecoCents: 650, channelId: canal._id, ...extra,
  });
  const ep = await Episode.create({
    seriesId: serie._id, episode_number: 1, title: 'Cap 1', status: 'published',
    panels: [{ image_url: 'https://cdn.example/p1.jpg', order: 0 }],
  });
  return { serie, ep, canal };
}

function eventoPago(serie, leitor, { valor = 650, sessionId = `cs_test_pago_${++n}`, status = 'paid', metadataValor = undefined } = {}) {
  return {
    id: `evt_${sessionId}`,
    type: 'checkout.session.completed',
    data: { object: {
      id: sessionId, payment_status: status, amount_total: valor, currency: 'brl', payment_intent: `pi_${sessionId}`,
      metadata: { tipo: 'bilhete_cinema', userId: leitor.id, seriesId: String(serie._id), channelId: String(serie.channelId), ...(metadataValor ? { amountCents: String(metadataValor) } : {}) },
    } },
  };
}
function enviarWebhook(evento, { assinar = true } = {}) {
  const payload = JSON.stringify(evento);
  const assinatura = assinar ? stripeTestUtil.webhooks.generateTestHeaderString({ payload, secret: SEGREDO }) : 't=1,v1=assinatura-falsa';
  return request(app).post('/api/payment/webhook').set('Content-Type', 'application/json').set('stripe-signature', assinatura).send(payload);
}
async function comprar(serie, leitor, opcoes) {
  const r = await enviarWebhook(eventoPago(serie, leitor, opcoes));
  expect(r.status).toBe(200);
  return BilheteCinema.findOne({ userId: leitor.id, seriesId: serie._id });
}
const abrirEpisodio = (ep, token) => com(request(app).get(`/api/content/episodes/${ep._id}`), token);
const putObra = (serie, corpo, token = admin()) => com(request(app).put(`/api/content/series/${serie._id}`), token).send(corpo);

// ═══════════════════════════════════════════════════════════════════════════
describe('C1: preço por obra no painel', () => {
  it('só obra FECHADA vende bilhete; preço em centavos inteiros; mensagem clara', async () => {
    const { serie } = await criarObra({ isFechada: false, bilhetePrecoCents: null });
    const semFechar = await putObra(serie, { bilhetePrecoCents: 650 });
    expect(semFechar.status).toBe(400);
    expect(semFechar.body.error).toMatch(/obra fechada/i);
    expect((await Series.findById(serie._id).lean()).bilhetePrecoCents).toBeNull();

    const ok = await putObra(serie, { isFechada: true, bilhetePrecoCents: 650 });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ isFechada: true, bilhetePrecoCents: 650 });

    for (const ruim of [50, 99, 50001, 6.5, '6,50', -1]) {
      const r = await putObra(serie, { bilhetePrecoCents: ruim });
      expect(r.status, `preço ${ruim}`).toBe(400);
    }
    expect((await Series.findById(serie._id).lean()).bilhetePrecoCents).toBe(650);
  });

  it('tirar o preço (null ou vazio) para de vender; reabrir a obra com preço é recusado', async () => {
    const { serie } = await criarObra();
    expect((await putObra(serie, { bilhetePrecoCents: null })).status).toBe(200);
    expect((await Series.findById(serie._id).lean()).bilhetePrecoCents).toBeNull();
    await putObra(serie, { bilhetePrecoCents: 700 });
    const reabrir = await putObra(serie, { isFechada: false });
    expect(reabrir.status).toBe(400); // preço 700 + em andamento
    expect((await putObra(serie, { isFechada: false, bilhetePrecoCents: '' })).status).toBe(200);
  });

  it('só admin mexe nos campos do bilhete (autor e leitor recebem 403) e obra inexistente é 404', async () => {
    const { serie } = await criarObra();
    const leitor = await criarLeitor();
    expect((await putObra(serie, { bilhetePrecoCents: 900 }, leitor.token)).status).toBe(403);
    expect((await putObra(serie, { bilhetePrecoCents: 900 }, null)).status).toBe(401);
    expect((await Series.findById(serie._id).lean()).bilhetePrecoCents).toBe(650);
    const fantasma = new mongoose.Types.ObjectId();
    expect((await com(request(app).put(`/api/content/series/${fantasma}`), admin()).send({ bilhetePrecoCents: 900 })).status).toBe(404);
  });
});

describe('C1: sessão de checkout (Stripe simulado)', () => {
  it('sai com o valor da obra, em BRL, em pagamento único, para o usuário do TOKEN (não do corpo)', async () => {
    const { serie } = await criarObra();
    const leitor = await criarLeitor();
    const outro = await criarLeitor();
    const r = await com(request(app).post('/api/bilhete/create-session'), leitor.token).send({ seriesId: String(serie._id), userId: outro.id, amountCents: 1 });
    expect(r.status).toBe(200);
    expect(r.body.url).toMatch(/^https:\/\/checkout\.stripe\.test\//);
    expect(pedidos).toHaveLength(1);
    const p = pedidos[0];
    expect(p.mode).toBe('payment');
    expect(p.line_items[0].price_data).toMatchObject({ currency: 'brl', unit_amount: 650 });
    expect(p.line_items[0].price_data.product_data.name).toContain(serie.title);
    expect(p.metadata).toMatchObject({ tipo: 'bilhete_cinema', userId: leitor.id, seriesId: String(serie._id), channelId: String(serie.channelId) });
    expect(p.payment_intent_data.metadata.tipo).toBe('bilhete_cinema');
    expect(p.success_url).toBe('https://www.lorflux.test/?bilhete=success');
    expect(p.cancel_url).toBe('https://www.lorflux.test/?bilhete=cancelled');
    // Criar a sessão NÃO é pagar: nada gravado.
    expect(await BilheteCinema.countDocuments({ seriesId: serie._id })).toBe(0);
  });

  it('sem login 401; id inválido 400; obra inexistente ou fora do catálogo 404', async () => {
    const { serie } = await criarObra({ isPublished: false });
    const leitor = await criarLeitor();
    expect((await request(app).post('/api/bilhete/create-session').send({ seriesId: String(serie._id) })).status).toBe(401);
    expect((await com(request(app).post('/api/bilhete/create-session'), leitor.token).send({ seriesId: 'xx' })).status).toBe(400);
    expect((await com(request(app).post('/api/bilhete/create-session'), leitor.token).send({ seriesId: String(serie._id) })).status).toBe(404);
    expect((await com(request(app).post('/api/bilhete/create-session'), leitor.token).send({ seriesId: String(new mongoose.Types.ObjectId()) })).status).toBe(404);
    expect(pedidos).toHaveLength(0);
  });

  it('recusas de negócio, sem tocar no Stripe', async () => {
    const leitor = await criarLeitor();
    const tentar = (s, token = leitor.token) => com(request(app).post('/api/bilhete/create-session'), token).send({ seriesId: String(s._id) });

    const emAndamento = (await criarObra({ isFechada: false })).serie;
    const r1 = await tentar(emAndamento);
    expect(r1.status).toBe(400);
    expect(r1.body.error).toMatch(/em andamento/);

    const semPreco = (await criarObra({ bilhetePrecoCents: null })).serie;
    const r2 = await tentar(semPreco);
    expect(r2.status).toBe(400);
    expect(r2.body.error).toMatch(/não vende/);

    const gratis = (await criarObra({ isPremium: false })).serie; // obra e capítulo gratuitos
    const r3 = await tentar(gratis);
    expect(r3.status).toBe(400);
    expect(r3.body.error).toMatch(/capítulos pagos/);

    const comAssinatura = (await criarObra()).serie;
    const r4 = await tentar(comAssinatura, auth.getToken('premium'));
    expect(r4.status).toBe(409);
    expect(r4.body.error).toMatch(/assinatura/i);

    const jaComprada = (await criarObra()).serie;
    await comprar(jaComprada, leitor);
    const r5 = await tentar(jaComprada);
    expect(r5.status).toBe(409);
    expect(r5.body.error).toMatch(/já tem o bilhete/);
    expect(pedidos).toHaveLength(0);
  });

  it('obra com UM capítulo pago (obra gratuita) também vende bilhete', async () => {
    const { serie } = await criarObra({ isPremium: false });
    await Episode.create({ seriesId: serie._id, episode_number: 2, title: 'Pago', status: 'published', isPremium: true });
    const leitor = await criarLeitor();
    const r = await com(request(app).post('/api/bilhete/create-session'), leitor.token).send({ seriesId: String(serie._id) });
    expect(r.status).toBe(200);
  });
});

describe('webhook do bilhete', () => {
  it('sem assinatura válida: 400 e nada gravado', async () => {
    const { serie } = await criarObra();
    const leitor = await criarLeitor();
    const r = await enviarWebhook(eventoPago(serie, leitor), { assinar: false });
    expect(r.status).toBe(400);
    expect(await BilheteCinema.countDocuments({ seriesId: serie._id })).toBe(0);
  });

  it('pagamento confirmado grava o bilhete com 80/20 congelado, canal e período', async () => {
    const { serie } = await criarObra();
    const leitor = await criarLeitor();
    const b = await comprar(serie, leitor, { valor: 650 });
    expect(b).toMatchObject({ amountCents: 650, authorShareCents: 520, platformShareCents: 130, status: 'ativo', currency: 'brl' });
    expect(String(b.channelId)).toBe(String(serie.channelId));
    expect(b.period).toMatch(/^\d{4}-\d{2}$/);
    expect(b.stripePaymentIntentId).toMatch(/^pi_/);
  });

  it('o valor vem do que foi PAGO, não do metadata; centavos que não dividem certo somam o total', async () => {
    const { serie } = await criarObra();
    const leitor = await criarLeitor();
    const b = await comprar(serie, leitor, { valor: 999, metadataValor: 1 });
    expect(b.amountCents).toBe(999);
    expect(b.authorShareCents + b.platformShareCents).toBe(999);
    expect(b.authorShareCents).toBe(Math.round(999 * 0.8));
  });

  it('o Stripe reenvia o mesmo evento: um bilhete só, e a corrida de dois ao mesmo tempo também', async () => {
    const { serie } = await criarObra();
    const leitor = await criarLeitor();
    const ev = eventoPago(serie, leitor, { sessionId: 'cs_test_reenvio_1' });
    const rs = await Promise.all([enviarWebhook(ev), enviarWebhook(ev), enviarWebhook(ev)]);
    rs.forEach(r => expect(r.status).toBe(200));
    expect(await BilheteCinema.countDocuments({ stripeSessionId: 'cs_test_reenvio_1' })).toBe(1);
  });

  it('sessão ainda não paga (payment_status unpaid): não registra', async () => {
    const { serie } = await criarObra();
    const leitor = await criarLeitor();
    const r = await enviarWebhook(eventoPago(serie, leitor, { status: 'unpaid' }));
    expect(r.status).toBe(200);
    expect(await BilheteCinema.countDocuments({ seriesId: serie._id })).toBe(0);
  });

  it('o apoio do Super Reader e a assinatura continuam pelos caminhos deles (o bilhete não os captura)', async () => {
    const { serie } = await criarObra();
    const leitor = await criarLeitor();
    const ev = eventoPago(serie, leitor, { sessionId: 'cs_test_sr_1' });
    ev.data.object.metadata.tipo = 'super_reader';
    expect((await enviarWebhook(ev)).status).toBe(200);
    expect(await BilheteCinema.countDocuments({ stripeSessionId: 'cs_test_sr_1' })).toBe(0);
    expect(await require('../../models/SuperReaderContribution').countDocuments({ stripeSessionId: 'cs_test_sr_1' })).toBe(1);
  });
});

describe('entrega: o bilhete libera a obra comprada, e só ela', () => {
  it('antes da compra: 403 com a oferta; depois: o conteúdo; outro leitor e outra obra continuam fechados', async () => {
    const { serie, ep } = await criarObra();
    const outraObra = await criarObra();
    const leitor = await criarLeitor();
    const intruso = await criarLeitor();

    const antes = await abrirEpisodio(ep, leitor.token);
    expect(antes.status).toBe(403);
    expect(antes.body.code).toBe('assinatura_necessaria');
    expect(antes.body.obra.bilhete).toEqual({ seriesId: String(serie._id), priceCents: 650 });

    await comprar(serie, leitor);
    const depois = await abrirEpisodio(ep, leitor.token);
    expect(depois.status).toBe(200);
    expect(depois.body.panels).toHaveLength(1);

    expect((await abrirEpisodio(ep, intruso.token)).status).toBe(403);
    expect((await abrirEpisodio(outraObra.ep, leitor.token)).status).toBe(403);
    expect((await abrirEpisodio(ep, null)).status).toBe(403); // visitante
  });

  it('a lista de episódios abre para o comprador e segue com a vitrine para os outros', async () => {
    const { serie } = await criarObra();
    const leitor = await criarLeitor();
    const outro = await criarLeitor();
    await comprar(serie, leitor);
    const lista = (token) => com(request(app).get(`/api/content/series/${serie._id}/episodes`), token);
    const dele = await lista(leitor.token);
    expect(dele.body[0].bloqueio).toBeUndefined();
    expect(dele.body[0].panels).toHaveLength(1);
    const alheia = await lista(outro.token);
    expect(alheia.body[0].bloqueio).toBe('assinatura_necessaria');
    expect(alheia.body[0].panels).toEqual([]);
  });

  it('oferta só aparece na obra FECHADA com preço (obra sem preço convida só a assinar)', async () => {
    const { ep } = await criarObra({ bilhetePrecoCents: null });
    const leitor = await criarLeitor();
    const r = await abrirEpisodio(ep, leitor.token);
    expect(r.status).toBe(403);
    expect(r.body.obra.bilhete).toBeUndefined();
  });
});

describe('C2: acesso enquanto a obra estiver no catálogo', () => {
  it('despublicar corta o acesso de quem comprou; republicar devolve; o bilhete não some', async () => {
    const { serie, ep } = await criarObra();
    const leitor = await criarLeitor();
    await comprar(serie, leitor);
    expect((await abrirEpisodio(ep, leitor.token)).status).toBe(200);

    await Series.updateOne({ _id: serie._id }, { $set: { isPublished: false } });
    expect((await abrirEpisodio(ep, leitor.token)).status).toBe(404);
    expect(await BilheteCinema.countDocuments({ seriesId: serie._id, status: 'ativo' })).toBe(1);

    await Series.updateOne({ _id: serie._id }, { $set: { isPublished: true } });
    expect((await abrirEpisodio(ep, leitor.token)).status).toBe(200);
  });

  it('não dá para comprar obra que saiu do catálogo', async () => {
    const { serie } = await criarObra();
    await Series.updateOne({ _id: serie._id }, { $set: { isPublished: false } });
    const leitor = await criarLeitor();
    expect((await com(request(app).post('/api/bilhete/create-session'), leitor.token).send({ seriesId: String(serie._id) })).status).toBe(404);
  });
});

describe('C2: aviso de 15 dias antes de obra licenciada sair', () => {
  let enviados;
  beforeEach(() => {
    enviados = [];
    emails.__setSenderForTests(async (m) => { enviados.push(m); return { messageId: 'x' }; });
  });
  afterAll(() => emails.__setSenderForTests(null));
  const emDias = (d) => new Date(Date.now() + d * 24 * 60 * 60 * 1000);

  it('avisa quem comprou, uma vez só, com o título e a data; quem não comprou não recebe', async () => {
    const { serie } = await criarObra({ licencaAte: emDias(10) });
    const a = await criarLeitor();
    const b = await criarLeitor();
    const semBilhete = await criarLeitor();
    await comprar(serie, a);
    await comprar(serie, b);

    const r1 = await bilhete.avisarSaidasProximas();
    const dele = r1.find(x => x.seriesId === String(serie._id));
    expect(dele).toMatchObject({ compradores: 2, enviados: 2, falhas: 0 });
    expect(enviados.map(m => m.to).sort()).toEqual([a.email, b.email].sort());
    expect(enviados.some(m => m.to === semBilhete.email)).toBe(false);
    expect(enviados[0].subject).toContain(serie.title);
    expect(enviados[0].html).toContain(serie.title);
    expect(enviados[0].html).toMatch(/\d{2}\/\d{2}\/\d{4}/);

    enviados.length = 0;
    await bilhete.avisarSaidasProximas();
    expect(enviados).toHaveLength(0); // não repete
  });

  it('só dentro dos 15 dias: saída em 20 dias ainda não avisa, em 14 avisa; já vencida não', async () => {
    const longe = (await criarObra({ licencaAte: emDias(20) })).serie;
    const perto = (await criarObra({ licencaAte: emDias(14) })).serie;
    const passada = (await criarObra({ licencaAte: emDias(-2) })).serie;
    const leitor = await criarLeitor();
    for (const s of [longe, perto, passada]) await comprar(s, leitor);
    await bilhete.avisarSaidasProximas();
    const titulos = enviados.map(m => m.subject);
    expect(titulos.some(t => t.includes(perto.title))).toBe(true);
    expect(titulos.some(t => t.includes(longe.title))).toBe(false);
    expect(titulos.some(t => t.includes(passada.title))).toBe(false);
  });

  it('obra Original e obra fora do catálogo nunca são avisadas', async () => {
    const original = (await criarObra({ licencaAte: emDias(5), isOriginal: true })).serie; // dado forçado: o painel não deixa
    const fora = (await criarObra({ licencaAte: emDias(5), isPublished: false })).serie;
    const leitor = await criarLeitor();
    await comprar(original, leitor);
    await comprar(fora, leitor);
    await bilhete.avisarSaidasProximas();
    expect(enviados.filter(m => m.subject.includes(original.title) || m.subject.includes(fora.title))).toHaveLength(0);
  });

  it('bilhete revogado e conta anonimizada não recebem', async () => {
    const { serie } = await criarObra({ licencaAte: emDias(7) });
    const revogado = await criarLeitor();
    const ativo = await criarLeitor();
    const b = await comprar(serie, revogado);
    await comprar(serie, ativo);
    await bilhete.revogarBilhete({ stripeSessionId: b.stripeSessionId });
    await BilheteCinema.create({ userId: null, seriesId: serie._id, channelId: serie.channelId, amountCents: 650, authorShareCents: 520, platformShareCents: 130, stripeSessionId: `cs_anon_${Date.now()}`, period: '2026-11' });
    await bilhete.avisarSaidasProximas();
    expect(enviados.map(m => m.to)).toEqual([ativo.email]);
  });

  it('se NENHUM e-mail saiu, tenta de novo na próxima varredura; se saiu algum, não repete', async () => {
    const { serie } = await criarObra({ licencaAte: emDias(7) });
    const a = await criarLeitor();
    const b = await criarLeitor();
    await comprar(serie, a);
    await comprar(serie, b);

    emails.__setSenderForTests(async () => { throw new Error('SMTP fora do ar'); });
    const r1 = await bilhete.avisarSaidasProximas();
    expect(r1.find(x => x.seriesId === String(serie._id))).toMatchObject({ enviados: 0, falhas: 2 });
    expect((await Series.findById(serie._id).lean()).avisoSaidaEnviadoEm).toBeNull();

    emails.__setSenderForTests(async (m) => { enviados.push(m); return {}; });
    await bilhete.avisarSaidasProximas();
    expect(enviados).toHaveLength(2);
    expect((await Series.findById(serie._id).lean()).avisoSaidaEnviadoEm).not.toBeNull();
  });

  it('duas varreduras ao mesmo tempo mandam um e-mail por comprador, não dois', async () => {
    const { serie } = await criarObra({ licencaAte: emDias(3) });
    const a = await criarLeitor();
    await comprar(serie, a);
    await Promise.all([bilhete.avisarSaidasProximas(), bilhete.avisarSaidasProximas()]);
    expect(enviados.filter(m => m.to === a.email)).toHaveLength(1);
  });

  it('GET /api/bilhete/me mostra o aviso dentro dos 15 dias, a data de saída e se a obra segue no catálogo', async () => {
    const perto = (await criarObra({ licencaAte: emDias(9) })).serie;
    const longe = (await criarObra({ licencaAte: emDias(60) })).serie;
    const original = (await criarObra({ isOriginal: true })).serie;
    const leitor = await criarLeitor();
    for (const s of [perto, longe, original]) await comprar(s, leitor);
    const r = await com(request(app).get('/api/bilhete/me'), leitor.token);
    expect(r.status).toBe(200);
    const por = Object.fromEntries(r.body.bilhetes.map(b => [b.title, b]));
    expect(por[perto.title]).toMatchObject({ avisoDeSaida: true, noCatalogo: true });
    expect(new Date(por[perto.title].saiDoCatalogoEm).getTime()).toBeGreaterThan(Date.now());
    expect(por[longe.title].avisoDeSaida).toBe(false);
    expect(por[original.title]).toMatchObject({ avisoDeSaida: false, saiDoCatalogoEm: null });
    expect((await request(app).get('/api/bilhete/me')).status).toBe(401);
  });
});

describe('C3: selo Lorflux Original', () => {
  it('o admin liga o selo e a obra volta com ele; Original não tem data de saída', async () => {
    const { serie } = await criarObra();
    const r = await putObra(serie, { isOriginal: true });
    expect(r.status).toBe(200);
    expect(r.body.isOriginal).toBe(true);
    const lista = await request(app).get('/api/content/series');
    const achada = (lista.body.series || lista.body).find(s => String(s._id) === String(serie._id));
    expect(achada?.isOriginal).toBe(true);

    const comData = await putObra(serie, { licencaAte: '2027-03-01T00:00:00.000Z' });
    expect(comData.status).toBe(400);
    expect(comData.body.error).toMatch(/Original/);
  });

  it('obra licenciada com data não vira Original sem tirar a data; data inválida é 400', async () => {
    const { serie } = await criarObra();
    expect((await putObra(serie, { licencaAte: '2027-03-01T00:00:00.000Z' })).status).toBe(200);
    expect((await putObra(serie, { isOriginal: true })).status).toBe(400);
    expect((await putObra(serie, { isOriginal: true, licencaAte: null })).status).toBe(200);
    expect((await putObra(serie, { licencaAte: 'não é data' })).status).toBe(400);
  });

  it('mudar a data de saída reabre o aviso de 15 dias', async () => {
    const { serie } = await criarObra({ licencaAte: new Date(Date.now() + 5 * 86400000), avisoSaidaEnviadoEm: new Date() });
    await putObra(serie, { licencaAte: new Date(Date.now() + 8 * 86400000).toISOString() });
    expect((await Series.findById(serie._id).lean()).avisoSaidaEnviadoEm).toBeNull();
  });

  it('os campos do bilhete não passam pelo portal do autor (só o admin mexe)', async () => {
    const { serie, canal } = await criarObra();
    const dono = await User.findById(canal.ownerId);
    dono.passwordHash = await bcrypt.hash('Senha@123', 4);
    await dono.save();
    const login = await request(app).post('/api/auth/login').send({ email: dono.email, password: 'Senha@123' });
    const r = await com(request(app).put(`/api/portal/series/${serie._id}`), login.body.accessToken).send({ isOriginal: true, bilhetePrecoCents: 1, isFechada: false });
    expect([200, 400, 403]).toContain(r.status);
    const doc = await Series.findById(serie._id).lean();
    expect(doc.isOriginal).toBe(false);
    expect(doc.bilhetePrecoCents).toBe(650);
    expect(doc.isFechada).toBe(true);
  });
});

describe('C4: repasse de 80% ao autor', () => {
  const periodoAtual = () => { const d = new Date(); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };

  it('o relatório soma 80% por canal no período, separado do pool; revogado fica de fora', async () => {
    const { serie, canal } = await criarObra();
    const a = await criarLeitor();
    const b = await criarLeitor();
    const c = await criarLeitor();
    await comprar(serie, a, { valor: 650 });
    await comprar(serie, b, { valor: 1000 });
    const bc = await comprar(serie, c, { valor: 2000 });
    await bilhete.revogarBilhete({ stripeSessionId: bc.stripeSessionId });

    const r = await com(request(app).get(`/api/admin/royalties/report?period=${periodoAtual()}`), admin());
    expect(r.status).toBe(200);
    const meu = r.body.bilhete.porCanal.find(x => String(x.channelId) === String(canal._id));
    expect(meu).toMatchObject({ compras: 2, autorCents: 520 + 800 });
    expect(meu.plataformaCents).toBeUndefined(); // shape público: só o que a tela usa
    expect(r.body.bilhete.totalAutorCents).toBeGreaterThanOrEqual(1320);
    expect(r.body.poolSuggested).toBeDefined(); // o pool segue ali, sem misturar
  });

  it('o CSV traz o bloco do Bilhete de Cinema', async () => {
    const { serie, canal } = await criarObra();
    await comprar(serie, await criarLeitor(), { valor: 650 });
    const r = await com(request(app).get(`/api/admin/royalties/export.csv?period=${periodoAtual()}`), admin());
    expect(r.status).toBe(200);
    expect(r.text).toContain('Bilhete de Cinema (80% ao autor)');
    expect(r.text).toContain('canal;compras;autor;plataforma');
    expect(r.text).toContain(`${canal.name};1;5.20;1.30`);
  });

  it('o relatório só vale para o admin', async () => {
    expect((await com(request(app).get(`/api/admin/royalties/report?period=${periodoAtual()}`), auth.getToken('user'))).status).toBe(403);
  });
});

describe('estorno: revogação do bilhete', () => {
  it('revogar tira o acesso e é idempotente', async () => {
    const { serie, ep } = await criarObra();
    const leitor = await criarLeitor();
    const b = await comprar(serie, leitor);
    expect((await abrirEpisodio(ep, leitor.token)).status).toBe(200);

    const r1 = await bilhete.revogarBilhete({ stripePaymentIntentId: b.stripePaymentIntentId, motivo: 'estorno 7 dias' });
    expect(r1).toMatchObject({ status: 'revogado', motivoRevogacao: 'estorno 7 dias' });
    expect((await abrirEpisodio(ep, leitor.token)).status).toBe(403);
    const r2 = await bilhete.revogarBilhete({ stripePaymentIntentId: b.stripePaymentIntentId });
    expect(r2.status).toBe('revogado');
    expect(r2.motivoRevogacao).toBe('estorno 7 dias'); // a segunda chamada não reescreve
    expect(await bilhete.revogarBilhete({ stripeSessionId: 'cs_que_nao_existe' })).toBeNull();
    await expect(bilhete.revogarBilhete({})).rejects.toThrow();
  });

  it('revogado, o leitor pode comprar de novo', async () => {
    const { serie } = await criarObra();
    const leitor = await criarLeitor();
    const b = await comprar(serie, leitor);
    await bilhete.revogarBilhete({ stripeSessionId: b.stripeSessionId });
    const r = await com(request(app).post('/api/bilhete/create-session'), leitor.token).send({ seriesId: String(serie._id) });
    expect(r.status).toBe(200);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe('C7: estorno automático pelo webhook (charge.refunded)', () => {
  const periodoAtual = () => { const d = new Date(); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };
  let seq = 0;
  const estorno = (b, extra = {}, evId = `evt_refund_${++seq}`) => ({
    id: evId, type: 'charge.refunded',
    data: { object: { id: `ch_${evId}`, payment_intent: b.stripePaymentIntentId, amount: 650, amount_refunded: 650, refunded: true, ...extra } },
  });

  it('estorno total no painel do Stripe bloqueia o acesso daquela compra sozinho', async () => {
    const { serie, ep } = await criarObra();
    const leitor = await criarLeitor();
    const b = await comprar(serie, leitor);
    expect((await abrirEpisodio(ep, leitor.token)).status).toBe(200);

    const r = await enviarWebhook(estorno(b));
    expect(r.status).toBe(200);
    expect((await abrirEpisodio(ep, leitor.token)).status).toBe(403);
    const depois = await BilheteCinema.findById(b._id).lean();
    expect(depois.status).toBe('revogado');
    expect(depois.revogadoEm).toBeTruthy();
    expect(depois.motivoRevogacao).toMatch(/estorno no Stripe/);
  });

  it('reenvio do mesmo evento não muda nada (motivo e data ficam os do primeiro)', async () => {
    const { serie } = await criarObra();
    const leitor = await criarLeitor();
    const b = await comprar(serie, leitor);
    const ev = estorno(b);
    expect((await enviarWebhook(ev)).status).toBe(200);
    const primeira = await BilheteCinema.findById(b._id).lean();
    expect((await enviarWebhook(ev)).status).toBe(200);
    expect((await enviarWebhook(estorno(b))).status).toBe(200); // outro evento do mesmo pagamento
    const depois = await BilheteCinema.findById(b._id).lean();
    expect(depois.status).toBe('revogado');
    expect(String(depois.revogadoEm)).toBe(String(primeira.revogadoEm));
    expect(depois.motivoRevogacao).toBe(primeira.motivoRevogacao);
    expect(await BilheteCinema.countDocuments({ stripePaymentIntentId: b.stripePaymentIntentId })).toBe(1);
  });

  it('só vale com assinatura do Stripe: evento sem assinatura válida é 400 e nada é revogado', async () => {
    const { serie, ep } = await criarObra();
    const leitor = await criarLeitor();
    const b = await comprar(serie, leitor);
    expect((await enviarWebhook(estorno(b), { assinar: false })).status).toBe(400);
    expect((await BilheteCinema.findById(b._id).lean()).status).toBe('ativo');
    expect((await abrirEpisodio(ep, leitor.token)).status).toBe(200);
  });

  it('estorno PARCIAL também bloqueia o acesso à obra (decisão do cliente em 07/12/2026)', async () => {
    const { serie, ep } = await criarObra();
    const leitor = await criarLeitor();
    const b = await comprar(serie, leitor);
    expect((await abrirEpisodio(ep, leitor.token)).status).toBe(200);
    const r = await enviarWebhook(estorno(b, { amount_refunded: 200, refunded: false }));
    expect(r.status).toBe(200);
    expect((await BilheteCinema.findById(b._id).lean()).status).toBe('revogado');
    expect((await abrirEpisodio(ep, leitor.token)).status).toBe(403);
    // outro estorno parcial do mesmo pagamento: nada muda
    const primeira = await BilheteCinema.findById(b._id).lean();
    expect((await enviarWebhook(estorno(b, { amount_refunded: 400, refunded: false }))).status).toBe(200);
    expect(String((await BilheteCinema.findById(b._id).lean()).revogadoEm)).toBe(String(primeira.revogadoEm));
  });

  it('estornos parciais que somam o total (amount_refunded = amount) revogam', async () => {
    const { serie } = await criarObra();
    const leitor = await criarLeitor();
    const b = await comprar(serie, leitor);
    await enviarWebhook(estorno(b, { amount_refunded: 650, refunded: false }));
    expect((await BilheteCinema.findById(b._id).lean()).status).toBe('revogado');
  });

  it('estorno só atinge a compra estornada: outra pessoa, mesma obra, segue com acesso', async () => {
    const { serie, ep } = await criarObra();
    const a = await criarLeitor();
    const c = await criarLeitor();
    const ba = await comprar(serie, a);
    await comprar(serie, c);
    await enviarWebhook(estorno(ba));
    expect((await abrirEpisodio(ep, a.token)).status).toBe(403);
    expect((await abrirEpisodio(ep, c.token)).status).toBe(200);
  });

  it('cobrança que não é de bilhete (Premium, Super Reader) é ignorada com 200', async () => {
    const ev = { id: 'evt_outro', type: 'charge.refunded', data: { object: { id: 'ch_outro', payment_intent: 'pi_que_nao_e_bilhete', amount: 1000, amount_refunded: 1000, refunded: true, metadata: { tipo: 'super_reader' } } } };
    expect((await enviarWebhook(ev)).status).toBe(200);
    const semPi = { id: 'evt_sem_pi', type: 'charge.refunded', data: { object: { id: 'ch_x', amount: 1, amount_refunded: 1, refunded: true } } };
    expect((await enviarWebhook(semPi)).status).toBe(200);
  });

  it('estorno que chega antes do bilhete ser gravado: erro para o Stripe reenviar, e na volta revoga', async () => {
    const { serie, ep } = await criarObra();
    const leitor = await criarLeitor();
    const sessao = eventoPago(serie, leitor);
    const pi = sessao.data.object.payment_intent;
    const cedo = { id: 'evt_cedo', type: 'charge.refunded', data: { object: { id: 'ch_cedo', payment_intent: pi, amount: 650, amount_refunded: 650, refunded: true, metadata: { tipo: 'bilhete_cinema' } } } };
    expect((await enviarWebhook(cedo)).status).toBe(500);
    expect((await enviarWebhook(sessao)).status).toBe(200); // a compra chega
    expect((await enviarWebhook(cedo)).status).toBe(200);   // o Stripe reenvia o estorno
    expect((await abrirEpisodio(ep, leitor.token)).status).toBe(403);
  });

  it('o repasse daquele bilhete sai do relatório e o estorno do mês aparece', async () => {
    const { serie, canal } = await criarObra();
    const leitor = await criarLeitor();
    const b = await comprar(serie, leitor);
    const relatorio = async () => (await com(request(app).get(`/api/admin/royalties/report?period=${periodoAtual()}`), admin())).body.bilhete;
    const antes = (await relatorio()).porCanal.find(c => String(c.channelId) === String(canal._id));
    expect(antes).toMatchObject({ compras: 1, autorCents: 520 });

    await enviarWebhook(estorno(b));
    const depois = await relatorio();
    expect(depois.porCanal.find(c => String(c.channelId) === String(canal._id))).toBeUndefined();
    expect(depois.estornos.quantidade).toBeGreaterThanOrEqual(1);
    expect(depois.estornos.autorCents).toBeGreaterThanOrEqual(520);
    expect(depois.estornos.deMesAnterior.quantidade).toBe(0);
  });

  it('estorno de compra de mês anterior vai para "de meses anteriores" (repasse daquele mês precisa de desconto)', async () => {
    const { serie } = await criarObra();
    const leitor = await criarLeitor();
    const b = await comprar(serie, leitor);
    const baseline = (await com(request(app).get(`/api/admin/royalties/report?period=${periodoAtual()}`), admin())).body.bilhete.estornos.deMesAnterior;
    await BilheteCinema.updateOne({ _id: b._id }, { $set: { period: '2020-01' } });
    await enviarWebhook(estorno(b));
    const r = (await com(request(app).get(`/api/admin/royalties/report?period=${periodoAtual()}`), admin())).body.bilhete.estornos.deMesAnterior;
    expect(r.quantidade).toBe(baseline.quantidade + 1);
    expect(r.autorCents).toBe(baseline.autorCents + 520);
  });
});

describe('LGPD', () => {
  it('a exportação traz os bilhetes e a exclusão da conta anonimiza sem tirar do repasse', async () => {
    const { serie, ep } = await criarObra();
    const leitor = await criarLeitor();
    const b = await comprar(serie, leitor);

    const exp = await com(request(app).get('/api/account/me/export'), leitor.token);
    expect(exp.status).toBe(200);
    expect(exp.body.bilhetesDeCinema).toEqual([expect.objectContaining({ seriesTitle: serie.title, amountCents: 650, status: 'ativo' })]);
    expect(JSON.stringify(exp.body.bilhetesDeCinema)).not.toContain('cs_test');

    const del = await com(request(app).delete('/api/account/me'), leitor.token).send({ password: 'Senha@123' });
    expect(del.status).toBe(200);
    const depois = await BilheteCinema.findById(b._id).lean();
    expect(depois.userId).toBeNull();
    expect(depois.authorShareCents).toBe(520); // continua no repasse
    expect((await abrirEpisodio(ep, null)).status).toBe(403);
  });
});
