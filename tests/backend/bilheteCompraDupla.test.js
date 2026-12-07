/**
 * Fase 7, frente C: compra dupla do Bilhete de Cinema (achado da revisao de
 * 07/12/2026). services/bilheteService.js `registrarCompra`, models/BilheteCinema.js
 * e o ramo 'bilhete_cinema' do webhook.
 *
 * O CASO REAL: o leitor abre o checkout em duas abas e paga as duas. A criacao
 * da sessao so confere "ja tem bilhete" no momento de abrir; as duas sessoes
 * nascem antes de qualquer pagamento. Sem outra barreira o webhook gravava dois
 * bilhetes ativos e o cliente era cobrado em dobro sem ninguem saber.
 *
 * O QUE GARANTE
 * - duas sessoes pagas, mesmo usuario e mesma obra: UM bilhete ativo; o segundo
 *   pagamento fica gravado como 'duplicado' (com o pagamento do Stripe a
 *   estornar), sem repasse e sem acesso extra, e o webhook responde 200;
 * - a corrida (dois webhooks ao mesmo tempo) tambem termina em 1 ativo + 1
 *   duplicado, sem 500;
 * - o indice unico parcial existe no banco: nao da para ter 2 ativos nem
 *   gravando direto;
 * - reenvio do webhook do duplicado nao cria outro registro; o estorno do
 *   duplicado e reconhecido e NAO mexe no bilhete bom;
 * - quem teve o bilhete revogado pode comprar de novo (o indice so vale p/ ativo).
 * O QUE NAO GARANTE: o estorno em si (e feito pelo Fellipe/Vin no painel do
 * Stripe, nada e chamado daqui).
 */
const request = require('supertest');
const bcrypt = require('bcrypt');
const db = require('../helpers/db');
const auth = require('../helpers/auth');

const stripeTestUtil = require('stripe')('sk_test_dummy_key_apenas_para_assinar_webhooks_em_teste');
const SEGREDO = 'whsec_test_bilhete_dupla';

let app, Series, Episode, Channel, User, BilheteCinema, bilhete;
let segredoOriginal;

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
  await BilheteCinema.init(); // garante os indices (inclusive o unico parcial)
  await auth.createUsers(app);
});
afterAll(async () => {
  process.env.STRIPE_WEBHOOK_SECRET = segredoOriginal;
  await db.closeDatabase();
});

let n = 0;
async function criarLeitor() {
  n += 1;
  const email = `leitor-dupla-${n}-${Date.now()}@lorflux.test`;
  const user = await User.create({ email, passwordHash: await bcrypt.hash('Senha@123', 4), nome: `Leitor ${n}`, role: 'user', isActive: true });
  const login = await request(app).post('/api/auth/login').send({ email, password: 'Senha@123' });
  return { id: String(user._id), token: login.body.accessToken };
}
async function criarObra() {
  n += 1;
  const dono = await User.create({ email: `autor-dupla-${n}-${Date.now()}@lorflux.test`, passwordHash: 'x', nome: 'Autor', role: 'user' });
  const canal = await Channel.create({ ownerId: dono._id, name: `Canal Dupla ${n} ${Date.now()}` });
  const serie = await Series.create({
    title: `Obra Dupla ${n}`, genre: 'Drama', content_type: 'hiqua', isPublished: true, content_rating: 'teen',
    isPremium: true, isFechada: true, bilhetePrecoCents: 650, channelId: canal._id,
  });
  const ep = await Episode.create({
    seriesId: serie._id, episode_number: 1, title: 'Cap 1', status: 'published',
    panels: [{ image_url: 'https://cdn.example/p1.jpg', order: 0 }],
  });
  return { serie, ep, canal };
}
function eventoPago(serie, leitor, sessionId, valor = 650) {
  return {
    id: `evt_${sessionId}`, type: 'checkout.session.completed',
    data: { object: {
      id: sessionId, payment_status: 'paid', amount_total: valor, currency: 'brl', payment_intent: `pi_${sessionId}`,
      metadata: { tipo: 'bilhete_cinema', userId: leitor.id, seriesId: String(serie._id), channelId: String(serie.channelId) },
    } },
  };
}
function enviarWebhook(evento) {
  const payload = JSON.stringify(evento);
  const assinatura = stripeTestUtil.webhooks.generateTestHeaderString({ payload, secret: SEGREDO });
  return request(app).post('/api/payment/webhook').set('Content-Type', 'application/json').set('stripe-signature', assinatura).send(payload);
}
const abrirEpisodio = (ep, token) => request(app).get(`/api/content/episodes/${ep._id}`).set('Authorization', `Bearer ${token}`);
const periodoAtual = () => { const d = new Date(); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };

describe('compra dupla do bilhete (duas abas de checkout pagas)', () => {
  it('duas sessoes pagas, mesmo usuario e obra: 1 bilhete ativo e o segundo pagamento fica como duplicado', async () => {
    const { serie, ep } = await criarObra();
    const leitor = await criarLeitor();

    expect((await enviarWebhook(eventoPago(serie, leitor, 'cs_dupla_a'))).status).toBe(200);
    expect((await enviarWebhook(eventoPago(serie, leitor, 'cs_dupla_b'))).status).toBe(200);

    expect(await BilheteCinema.countDocuments({ userId: leitor.id, seriesId: serie._id, status: 'ativo' })).toBe(1);
    const primeiro = await BilheteCinema.findOne({ stripeSessionId: 'cs_dupla_a' }).lean();
    const segundo = await BilheteCinema.findOne({ stripeSessionId: 'cs_dupla_b' }).lean();
    expect(primeiro.status).toBe('ativo');
    expect(segundo.status).toBe('duplicado');
    expect(String(segundo.duplicadoDe)).toBe(String(primeiro._id));
    // o dinheiro nao se perde em silencio: fica gravado o que estornar
    expect(segundo.amountCents).toBe(650);
    expect(segundo.stripePaymentIntentId).toBe('pi_cs_dupla_b');
    expect(segundo.motivoRevogacao).toMatch(/duplicad/i);
    expect(segundo.motivoRevogacao).toContain('pi_cs_dupla_b');
    // o leitor segue com o acesso do bilhete bom
    expect((await abrirEpisodio(ep, leitor.token)).status).toBe(200);
  });

  it('o duplicado nao entra no repasse do autor nem em "estornos"', async () => {
    const { serie, canal } = await criarObra();
    const leitor = await criarLeitor();
    await enviarWebhook(eventoPago(serie, leitor, 'cs_dupla_rep_a'));
    await enviarWebhook(eventoPago(serie, leitor, 'cs_dupla_rep_b'));
    const r = await request(app).get(`/api/admin/royalties/report?period=${periodoAtual()}`).set('Authorization', `Bearer ${auth.getToken('admin')}`);
    expect(r.status).toBe(200);
    const meu = r.body.bilhete.porCanal.find(x => String(x.channelId) === String(canal._id));
    expect(meu).toMatchObject({ compras: 1, autorCents: 520 });
    expect(r.body.bilhete.estornos.quantidade).toBe(0);
  });

  it('a corrida: dois pagamentos chegando ao mesmo tempo terminam em 1 ativo + 1 duplicado, sem erro', async () => {
    const { serie } = await criarObra();
    const leitor = await criarLeitor();
    const rs = await Promise.all([
      enviarWebhook(eventoPago(serie, leitor, 'cs_corrida_a')),
      enviarWebhook(eventoPago(serie, leitor, 'cs_corrida_b')),
    ]);
    rs.forEach(r => expect(r.status).toBe(200));
    const todos = await BilheteCinema.find({ userId: leitor.id, seriesId: serie._id }).lean();
    expect(todos.map(b => b.status).sort()).toEqual(['ativo', 'duplicado']);
  });

  it('reenvio do webhook do duplicado nao cria outro registro', async () => {
    const { serie } = await criarObra();
    const leitor = await criarLeitor();
    await enviarWebhook(eventoPago(serie, leitor, 'cs_reenvio_a'));
    const ev = eventoPago(serie, leitor, 'cs_reenvio_b');
    expect((await enviarWebhook(ev)).status).toBe(200);
    expect((await enviarWebhook(ev)).status).toBe(200);
    expect(await BilheteCinema.countDocuments({ userId: leitor.id, seriesId: serie._id })).toBe(2);
  });

  it('o indice unico parcial existe: nem gravando direto no banco ha 2 ativos para o mesmo usuario e obra', async () => {
    const { serie } = await criarObra();
    const leitor = await criarLeitor();
    await enviarWebhook(eventoPago(serie, leitor, 'cs_indice_a'));
    const base = { userId: leitor.id, seriesId: serie._id, channelId: serie.channelId, amountCents: 650, authorShareCents: 520, platformShareCents: 130, period: periodoAtual() };
    await expect(BilheteCinema.create({ ...base, stripeSessionId: 'cs_indice_b' })).rejects.toMatchObject({ code: 11000 });
    // conta anonimizada (userId null) e outros status nao entram no indice
    await expect(BilheteCinema.create({ ...base, userId: null, stripeSessionId: 'cs_indice_c' })).resolves.toBeTruthy();
    await expect(BilheteCinema.create({ ...base, userId: null, stripeSessionId: 'cs_indice_d' })).resolves.toBeTruthy();
    await expect(BilheteCinema.create({ ...base, status: 'revogado', stripeSessionId: 'cs_indice_e' })).resolves.toBeTruthy();
  });

  it('estornar o duplicado e reconhecido e NAO tira o acesso do bilhete bom', async () => {
    const { serie, ep } = await criarObra();
    const leitor = await criarLeitor();
    await enviarWebhook(eventoPago(serie, leitor, 'cs_estorno_a'));
    await enviarWebhook(eventoPago(serie, leitor, 'cs_estorno_b'));
    const r = await enviarWebhook({
      id: 'evt_refund_dup', type: 'charge.refunded',
      data: { object: { id: 'ch_dup', payment_intent: 'pi_cs_estorno_b', amount: 650, amount_refunded: 650, refunded: true } },
    });
    expect(r.status).toBe(200);
    const bom = await BilheteCinema.findOne({ stripeSessionId: 'cs_estorno_a' }).lean();
    const dup = await BilheteCinema.findOne({ stripeSessionId: 'cs_estorno_b' }).lean();
    expect(bom.status).toBe('ativo');
    expect(dup.status).toBe('duplicado');
    expect(dup.estornadoEm).toBeTruthy();
    expect((await abrirEpisodio(ep, leitor.token)).status).toBe(200);
  });

  it('estorno PARCIAL do duplicado tambem NAO tira o acesso do bilhete bom', async () => {
    const { serie, ep } = await criarObra();
    const leitor = await criarLeitor();
    await enviarWebhook(eventoPago(serie, leitor, 'cs_parcial_a'));
    await enviarWebhook(eventoPago(serie, leitor, 'cs_parcial_b'));
    const r = await enviarWebhook({
      id: 'evt_refund_dup_parcial', type: 'charge.refunded',
      data: { object: { id: 'ch_dup_p', payment_intent: 'pi_cs_parcial_b', amount: 650, amount_refunded: 200, refunded: false } },
    });
    expect(r.status).toBe(200);
    expect((await BilheteCinema.findOne({ stripeSessionId: 'cs_parcial_a' }).lean()).status).toBe('ativo');
    expect((await BilheteCinema.findOne({ stripeSessionId: 'cs_parcial_b' }).lean()).status).toBe('duplicado');
    expect((await abrirEpisodio(ep, leitor.token)).status).toBe(200);
  });

  it('bilhete revogado (estorno) nao impede comprar de novo; outro leitor e outra obra nao sao afetados', async () => {
    const { serie } = await criarObra();
    const outraObra = (await criarObra()).serie;
    const leitor = await criarLeitor();
    const outro = await criarLeitor();
    await enviarWebhook(eventoPago(serie, leitor, 'cs_novo_a'));
    await bilhete.revogarBilhete({ stripeSessionId: 'cs_novo_a' });
    await enviarWebhook(eventoPago(serie, leitor, 'cs_novo_b'));
    await enviarWebhook(eventoPago(serie, outro, 'cs_novo_c'));
    await enviarWebhook(eventoPago(outraObra, leitor, 'cs_novo_d'));
    const status = async (s) => (await BilheteCinema.findOne({ stripeSessionId: s }).lean()).status;
    expect(await status('cs_novo_a')).toBe('revogado');
    expect(await status('cs_novo_b')).toBe('ativo');
    expect(await status('cs_novo_c')).toBe('ativo');
    expect(await status('cs_novo_d')).toBe('ativo');
  });
});
