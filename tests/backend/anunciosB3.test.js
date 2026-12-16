/**
 * Fase 7 B3: anúncios de terceiros x promoção das produções da Lorflux (cada um
 * com cadastro e relatório), ID do AdSense validado, e receita do AdSense no
 * repasse (60% autor / 40% Lorflux, rateio pelos pontos do pool).
 */
const request = require('supertest');
const db = require('../helpers/db');
const auth = require('../helpers/auth');

let app;
let engagementLogger;
let Ad, EngagementEvent, AdsenseReceita, Setting;

const periodoAtual = () => {
  const n = new Date();
  return `${n.getUTCFullYear()}-${String(n.getUTCMonth() + 1).padStart(2, '0')}`;
};
const admin = () => ({ Authorization: `Bearer ${auth.getToken('admin')}` });

beforeAll(async () => {
  await db.connect();
  app = require('../../server');
  engagementLogger = require('../../services/engagementLogger');
  Ad = require('../../models/Ad');
  EngagementEvent = require('../../models/EngagementEvent');
  AdsenseReceita = require('../../models/AdsenseReceita');
  Setting = require('../../models/Setting');
  await auth.createUsers(app);
});
afterAll(() => db.closeDatabase());

let ipSeq = 0;
const novoIp = () => `30.${Math.floor(ipSeq / 250)}.${ipSeq++ % 250}.7`;

describe('cadastro por tipo', () => {
  it('anúncio sem tipo vale como terceiro; promoção é aceita; tipo inválido é 400', async () => {
    const a = await request(app).post('/api/admin/ads').set(admin())
      .send({ title: 'Marca X', image_url: 'https://x.com/a.png' });
    expect(a.status).toBe(201);
    expect(a.body.tipo).toBe('terceiro');

    const p = await request(app).post('/api/admin/ads').set(admin())
      .send({ title: 'Nova obra Lorflux', image_url: 'https://x.com/p.png', tipo: 'promocao' });
    expect(p.status).toBe(201);
    expect(p.body.tipo).toBe('promocao');

    const ruim = await request(app).post('/api/admin/ads').set(admin())
      .send({ title: 'Y', image_url: 'https://x.com/y.png', tipo: 'google' });
    expect(ruim.status).toBe(400);

    const edit = await request(app).put(`/api/admin/ads/${a.body._id}`).set(admin()).send({ tipo: 'promocao' });
    expect(edit.body.tipo).toBe('promocao');
    const editRuim = await request(app).put(`/api/admin/ads/${a.body._id}`).set(admin()).send({ tipo: 'x' });
    expect(editRuim.status).toBe(400);
  });

  it('a lista pública traz o tipo (o site escolhe terceiros antes da promoção)', async () => {
    await Ad.deleteMany({});
    await Ad.create({ title: 'T', image_url: 'https://x.com/t.png' });
    await Ad.create({ title: 'P', image_url: 'https://x.com/p.png', tipo: 'promocao' });
    const r = await request(app).get('/api/content/ads');
    expect(r.body.map(a => a.tipo).sort()).toEqual(['promocao', 'terceiro']);
  });
});

describe('relatório de anúncios', () => {
  it('separa terceiros e promoção, com impressões, cliques e CTR do mês', async () => {
    await Ad.deleteMany({});
    await EngagementEvent.deleteMany({});
    const t = await Ad.create({ title: 'Terceiro', image_url: 'https://x.com/t.png', advertiser: 'Marca' });
    const p = await Ad.create({ title: 'Promo', image_url: 'https://x.com/p.png', tipo: 'promocao' });
    for (let i = 0; i < 4; i++) await engagementLogger.logEvent({ type: 'ad_impression', adId: t._id, ip: novoIp(), ua: 'x' });
    await engagementLogger.logEvent({ type: 'ad_click', adId: t._id, ip: novoIp(), ua: 'x' });
    for (let i = 0; i < 2; i++) await engagementLogger.logEvent({ type: 'ad_impression', adId: p._id, ip: novoIp(), ua: 'x' });

    const r = await request(app).get(`/api/admin/ads/relatorio?period=${periodoAtual()}`).set(admin());
    expect(r.status).toBe(200);
    expect(r.body.terceiros).toMatchObject({ impressions: 4, clicks: 1, ctr: 0.25 });
    expect(r.body.terceiros.anuncios[0]).toMatchObject({ title: 'Terceiro', advertiser: 'Marca', impressions: 4, clicks: 1 });
    expect(r.body.promocao).toMatchObject({ impressions: 2, clicks: 0, ctr: 0 });
    expect(r.body.promocao.anuncios[0].title).toBe('Promo');
  });

  it('pede mês válido e só o admin lê', async () => {
    expect((await request(app).get('/api/admin/ads/relatorio?period=2026-13').set(admin())).status).toBe(400);
    expect((await request(app).get(`/api/admin/ads/relatorio?period=${periodoAtual()}`)).status).toBe(401);
    const user = await request(app).get(`/api/admin/ads/relatorio?period=${periodoAtual()}`)
      .set('Authorization', `Bearer ${auth.getToken('user')}`);
    expect(user.status).toBe(403);
  });

  it('impressão de promoção da Lorflux não conta no pool de royalties (não gera receita)', async () => {
    await Ad.deleteMany({});
    await EngagementEvent.deleteMany({});
    const t = await Ad.create({ title: 'T', image_url: 'https://x.com/t.png' });
    const p = await Ad.create({ title: 'P', image_url: 'https://x.com/p.png', tipo: 'promocao' });
    await engagementLogger.logEvent({ type: 'ad_impression', adId: t._id, ip: novoIp(), ua: 'x' });
    await engagementLogger.logEvent({ type: 'ad_impression', adId: p._id, ip: novoIp(), ua: 'x' });
    await engagementLogger.logEvent({ type: 'ad_impression', adId: p._id, ip: novoIp(), ua: 'x' });
    const r = await request(app).get(`/api/admin/royalties/report?period=${periodoAtual()}`).set(admin());
    expect(r.body.adImpressions).toBe(1);
  });
});

describe('ID do AdSense', () => {
  const put = (key, value) => request(app).put(`/api/settings/${key}`).set(admin()).send({ value });

  it('aceita o formato do Google e o vazio (desliga o AdSense); recusa o resto', async () => {
    expect((await put('adsense_slot_id', '1234567890')).status).toBe(200);
    expect((await put('adsense_client_id', 'ca-pub-1234567890123456')).status).toBe(200);
    expect((await put('adsense_slot_id', '')).status).toBe(200);
    expect((await put('adsense_slot_id', '12"><script>')).status).toBe(400);
    expect((await put('adsense_client_id', 'pub-123')).status).toBe(400);
    const pub = await request(app).get('/api/settings/public');
    expect(pub.body.adsense_slot_id).toBe('');
  });
});

describe('parte dos autores na receita do AdSense (revisão da fase 7, B3)', () => {
  const put = (value) => request(app).put('/api/settings/adsense_author_share').set(admin()).send({ value });

  it('aceita fração de 0 a 1 com ponto, e o vazio (volta ao padrão de 60%)', async () => {
    for (const ok of ['0', '0.6', '0.75', '1', 0.5, ' 0.4 ', '']) {
      expect((await put(ok)).status, `valor ${JSON.stringify(ok)}`).toBe(200);
    }
    expect((await put('0.4')).body.value).toBe('0.4');
  });

  it('recusa o que geraria repasse errado: percentual (60), negativo, vírgula, texto, acima de 1', async () => {
    for (const ruim of ['60', '-0.1', '0,6', '1.01', 'abc', '0.6%', '1e0', '.5', { $gt: 0 }]) {
      expect((await put(ruim)).status, `valor ${JSON.stringify(ruim)}`).toBe(400);
    }
    // O que estava gravado antes (0.4) continua.
    const doc = await Setting.findOne({ key: 'adsense_author_share' }).lean();
    expect(doc.value).toBe('0.4');
    await Setting.deleteMany({ key: 'adsense_author_share' });
  });
});

describe('receita do AdSense no repasse', () => {
  let chA, chB, sA, sB;
  const Series = () => require('../../models/Series');

  beforeAll(async () => {
    await EngagementEvent.deleteMany({});
    await Setting.deleteMany({ key: 'adsense_author_share' });
    const Channel = require('../../models/Channel');
    chA = await Channel.create({ ownerId: auth.getId('admin'), name: 'Canal A' });
    chB = await Channel.create({ ownerId: auth.getId('admin'), name: 'Canal B' });
    sA = await Series().create({ title: 'Obra A', genre: 'x', content_type: 'hiqua', channelId: chA._id, isPublished: true });
    sB = await Series().create({ title: 'Obra B', genre: 'x', content_type: 'hiqua', channelId: chB._id, isPublished: true });
    // 2 pontos para A, 1 para B (IPs distintos para não cair no dedupe)
    for (const s of [sA, sA, sB]) {
      await engagementLogger.logEvent({ type: 'view', seriesId: s._id, ip: novoIp(), ua: 'x' });
    }
  });

  const salvar = (body) => request(app).put('/api/admin/royalties/adsense').set(admin()).send(body);
  const relatorio = () => request(app).get(`/api/admin/royalties/report?period=${periodoAtual()}`).set(admin());

  it('sem receita informada: tudo zero', async () => {
    const r = await relatorio();
    expect(r.body.adsense).toMatchObject({ informada: false, receitaCents: 0, autorCents: 0, plataformaCents: 0 });
  });

  it('R$ 100,00: 60% autores (R$ 60,00 rateado 2/3 e 1/3), 40% Lorflux; soma exata', async () => {
    expect((await salvar({ period: periodoAtual(), valorCents: 10000 })).status).toBe(200);
    const r = await relatorio();
    expect(r.body.adsense).toMatchObject({ informada: true, receitaCents: 10000, autorCents: 6000, plataformaCents: 4000, naoRateadoCents: 0 });
    const porNome = Object.fromEntries(r.body.adsense.porCanal.map(c => [c.channelName, c.autorCents]));
    expect(porNome).toEqual({ 'Canal A': 4000, 'Canal B': 2000 });
  });

  it('centavo que sobra no rateio não some (R$ 1,00 -> autores 60, A 40 e B 20)', async () => {
    await salvar({ period: periodoAtual(), valorCents: 101 });
    const r = await relatorio();
    const soma = r.body.adsense.porCanal.reduce((s, c) => s + c.autorCents, 0);
    expect(soma).toBe(r.body.adsense.autorCents);
    expect(r.body.adsense.autorCents + r.body.adsense.plataformaCents).toBe(101);
  });

  it('informar de novo corrige o valor (um registro por mês)', async () => {
    await salvar({ period: periodoAtual(), valorCents: 500 });
    expect(await AdsenseReceita.countDocuments({ period: periodoAtual() })).toBe(1);
    expect((await relatorio()).body.adsense.receitaCents).toBe(500);
  });

  it('o CSV traz o bloco do AdSense', async () => {
    await salvar({ period: periodoAtual(), valorCents: 10000 });
    const r = await request(app).get(`/api/admin/royalties/export.csv?period=${periodoAtual()}`).set(admin());
    expect(r.text).toContain('AdSense (receita informada pelo admin)');
    expect(r.text).toContain('Canal A;40.00');
    expect(r.text).toContain('TOTAL;60.00;plataforma 40.00;receita 100.00');
  });

  it('valida: centavos inteiros, mês, e só admin', async () => {
    expect((await salvar({ period: periodoAtual(), valorCents: 10.5 })).status).toBe(400);
    expect((await salvar({ period: periodoAtual(), valorCents: -1 })).status).toBe(400);
    expect((await salvar({ period: periodoAtual(), valorCents: '100' })).status).toBe(400);
    expect((await salvar({ period: '2026-99', valorCents: 100 })).status).toBe(400);
    const user = await request(app).put('/api/admin/royalties/adsense')
      .set('Authorization', `Bearer ${auth.getToken('user')}`).send({ period: periodoAtual(), valorCents: 100 });
    expect(user.status).toBe(403);
  });

  it('mês sem nenhum ponto: a parte dos autores aparece como não rateada', async () => {
    await salvar({ period: '2020-01', valorCents: 1000 });
    const r = await request(app).get('/api/admin/royalties/report?period=2020-01').set(admin());
    expect(r.body.adsense).toMatchObject({ autorCents: 600, plataformaCents: 400, naoRateadoCents: 600, porCanal: [] });
  });
});

describe('ratearCentavos', () => {
  const { ratearCentavos } = require('../../services/royaltyReportService');
  it('a soma das partes é sempre o total', () => {
    expect(ratearCentavos(100, [1, 1, 1]).reduce((a, b) => a + b, 0)).toBe(100);
    expect(ratearCentavos(7, [3, 3, 3, 1])).toHaveLength(4);
    expect(ratearCentavos(7, [3, 3, 3, 1]).reduce((a, b) => a + b, 0)).toBe(7);
    expect(ratearCentavos(0, [1, 2])).toEqual([0, 0]);
    expect(ratearCentavos(50, [0, 0])).toEqual([0, 0]);
  });
});
