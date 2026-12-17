/**
 * Teste de regressao: apagar um PAINEL no meio de um lote de baloes mandava o
 * balao para o painel vizinho.
 *
 * DEFEITO (linguagem de negocio): o Master e o autor escolhem o idioma e mandam
 * um lote de baloes, um pedido por painel, cada um com o NUMERO do painel que a
 * tela mostrava quando o lote foi montado. Se um painel e apagado (grade do
 * Meu Estudio, outro admin) enquanto o lote viaja, todos os painéis depois dele
 * sobem uma posicao: o pedido "painel 4" cai no que era o 5. O balao aparece no
 * capitulo no painel errado e ninguem ve erro. Era o "O que continua aberto" de
 * REGRESSOES.md (24/11/2026), registrado como defeito separado e nao medido; o
 * conserto de 24/11 (`balaoLoteParalelo.test.js`) so cobre gravacao em paralelo.
 *
 * Conserto: os pedidos passam a levar tambem o `_id` do painel (`panelId`), e o
 * servico (services/episodePanelService.js) acha a posicao ATUAL pelo `_id`, com
 * o `_id` na condicao do update. Painel que sumiu = 404, nunca o vizinho.
 * Sem `panelId` (cliente antigo) vale o indice, como antes.
 *
 * O QUE NAO GARANTE: a tela (tests/frontend/balaoLoteIdDoPainel.test.tsx).
 */
const request = require('supertest');
const bcrypt = require('bcrypt');
const mongoose = require('mongoose');
const db = require('../helpers/db');
const auth = require('../helpers/auth');

let app, Episode, Series, Channel, User, svc;

beforeAll(async () => {
  await db.connect();
  app = require('../../server');
  Episode = require('../../models/Episode');
  Series = require('../../models/Series');
  Channel = require('../../models/Channel');
  User = require('../../models/User');
  svc = require('../../services/episodePanelService');
  await auth.createUsers(app);
});

afterAll(() => db.closeDatabase());

const N = 6;

async function episodioCom(n) {
  // A grade (apagar por _id) confere a obra do episodio, entao ela existe.
  const serie = await Series.create({ title: `Obra do lote ${Date.now()}-${Math.random()}`, content_type: 'hiqua', isPublished: false, genre: 'Drama', content_rating: 'teen' });
  return Episode.create({
    seriesId: serie._id,
    episode_number: 1,
    title: 'Cap do lote com painel apagado',
    panels: Array.from({ length: n }, (_, i) => ({ image_url: `https://cdn/base${i + 1}.jpg`, order: i + 1 })),
  });
}

// O balao de cada painel leva o numero ORIGINAL do painel no nome: se aparecer
// no painel de outro numero, foi para o vizinho.
const balao = (i) => `https://cdn/en-do-painel-${i + 1}.png`;
const baseDe = (p) => p.image_url;

async function apagarPelaGrade(episodeId, painelIds) {
  // A mesma rota que a grade usa (apagar por _id, nunca por indice).
  const r = await request(app)
    .post(`/api/edicao-paineis/${episodeId}/apagar`)
    .set('Authorization', `Bearer ${auth.getToken('admin')}`)
    .send({ paineis: painelIds });
  expect(r.status).toBe(200);
}

async function lerPaineis(episodeId) {
  return (await Episode.findById(episodeId).lean()).panels;
}

// Cada painel que sobrou so pode ter o balao que foi feito para ELE.
function expectBalaoNoPainelCerto(paineis) {
  for (const p of paineis) {
    const n = Number(/base(\d+)\.jpg/.exec(baseDe(p))[1]);
    const urls = (p.translationLayers || []).map(l => l.imageUrl);
    expect(urls.every(u => u === balao(n - 1)), `painel ${n} ficou com ${urls}`).toBe(true);
  }
}

describe('balao em lote com painel apagado no meio', () => {
  it('servico: apaga o painel 3 e manda o lote com os indices antigos e o _id: cada balao no seu painel, o do apagado recusado', async () => {
    const ep = await episodioCom(N);
    const antes = await lerPaineis(ep._id);
    const ids = antes.map(p => String(p._id));
    await apagarPelaGrade(ep._id, [ids[2]]); // o painel #3 some; do #4 em diante sobem uma posicao

    const r = await Promise.allSettled(
      ids.map((id, i) => svc.setTranslationLayer(ep._id, i, 'en', balao(i), id))
    );
    expect(r.map(x => x.status)).toEqual(['fulfilled', 'fulfilled', 'rejected', 'fulfilled', 'fulfilled', 'fulfilled']);
    expect(r[2].reason).toMatchObject({ status: 404 });

    const depois = await lerPaineis(ep._id);
    expect(depois).toHaveLength(N - 1);
    expectBalaoNoPainelCerto(depois);
    // E todos os que sobraram receberam o seu.
    expect(depois.map(p => (p.translationLayers || []).length)).toEqual([1, 1, 1, 1, 1]);
  });

  it('servico: o painel apagado era o ULTIMO, o lote nao estoura nem grava no vizinho', async () => {
    const ep = await episodioCom(3);
    const ids = (await lerPaineis(ep._id)).map(p => String(p._id));
    await apagarPelaGrade(ep._id, [ids[2]]);
    await expect(svc.setTranslationLayer(ep._id, 2, 'en', balao(2), ids[2])).rejects.toMatchObject({ status: 404 });
    expectBalaoNoPainelCerto(await lerPaineis(ep._id));
  });

  it('o painel mudou de posicao: o balao do _id vai para a posicao nova, e a resposta e o painel certo', async () => {
    const ep = await episodioCom(4);
    const ids = (await lerPaineis(ep._id)).map(p => String(p._id));
    await apagarPelaGrade(ep._id, [ids[0]]);
    const painel = await svc.setTranslationLayer(ep._id, 3, 'es', 'https://cdn/es-do-4.png', ids[3]);
    expect(String(painel._id)).toBe(ids[3]);
    const depois = await lerPaineis(ep._id);
    expect(depois.map(p => baseDe(p))).toEqual(['https://cdn/base2.jpg', 'https://cdn/base3.jpg', 'https://cdn/base4.jpg']);
    expect(depois[2].translationLayers.map(l => l.imageUrl)).toEqual(['https://cdn/es-do-4.png']);
    expect(depois[0].translationLayers).toEqual([]);
    expect(depois[1].translationLayers).toEqual([]);
  });

  it('rota do admin: apagar um painel EM PARALELO com o lote nunca poe balao em painel de outro numero', async () => {
    const tok = auth.getToken('admin');
    for (let rodada = 0; rodada < 5; rodada++) {
      const ep = await episodioCom(N);
      const ids = (await lerPaineis(ep._id)).map(p => String(p._id));
      const lote = ids.map((id, i) =>
        request(app).put(`/api/content/episodes/${ep._id}/panels/${i}/translations`)
          .set('Authorization', `Bearer ${tok}`)
          .send({ language: 'en', imageUrl: balao(i), panelId: id }));
      const apagar = request(app).post(`/api/edicao-paineis/${ep._id}/apagar`)
        .set('Authorization', `Bearer ${tok}`).send({ paineis: [ids[1]] });
      const rs = await Promise.all([...lote, apagar]);
      // 200 (gravou) ou 404 (o painel ja tinha sido apagado): nunca 500.
      rs.slice(0, N).forEach(r => expect([200, 404]).toContain(r.status));
      expectBalaoNoPainelCerto(await lerPaineis(ep._id));
    }
  });

  it('rota do Meu Estudio leva o _id: o painel apagado da 404 e o outro grava no painel certo', async () => {
    const email = `balao-apagar-${Date.now()}@lorflux.test`;
    const user = await User.create({ email, passwordHash: await bcrypt.hash('Senha@123', 10), nome: 'Autor Apagar', role: 'user' });
    const login = await request(app).post('/api/auth/login').send({ email, password: 'Senha@123' });
    const token = login.body.accessToken;
    await Channel.create({ ownerId: user._id, name: `Canal Apagar ${Date.now()}` });
    const serie = await request(app).post('/api/portal/series').set('Authorization', `Bearer ${token}`).send({ title: 'Serie Apagar' });
    const cap = await request(app).post(`/api/portal/series/${serie.body._id}/episodios`)
      .set('Authorization', `Bearer ${token}`).send({ title: 'Cap Apagar', episode_number: 1 });
    await request(app).post(`/api/portal/episodios/${cap.body._id}/paineis`).set('Authorization', `Bearer ${token}`)
      .send({ panels: Array.from({ length: 4 }, (_, i) => ({ image_url: `https://cdn/base${i + 1}.jpg`, order: i + 1 })) });
    const ids = (await lerPaineis(cap.body._id)).map(p => String(p._id));
    const ap = await request(app).post(`/api/edicao-paineis/${cap.body._id}/apagar`)
      .set('Authorization', `Bearer ${token}`).send({ paineis: [ids[1]] });
    expect(ap.status).toBe(200);

    const rs = await Promise.all(ids.map((id, i) =>
      request(app).put(`/api/portal/episodios/${cap.body._id}/paineis/${i}/traducoes`)
        .set('Authorization', `Bearer ${token}`).send({ language: 'zh', imageUrl: balao(i), panelId: id })));
    expect(rs.map(r => r.status)).toEqual([200, 404, 200, 200]);
    const depois = await lerPaineis(cap.body._id);
    expectBalaoNoPainelCerto(depois);
    expect(depois.map(p => p.translationLayers.length)).toEqual([1, 1, 1]);
  });

  it('sem panelId (cliente antigo) vale o indice, como sempre', async () => {
    const ep = await episodioCom(3);
    const painel = await svc.setTranslationLayer(ep._id, 1, 'en', balao(1));
    expect(baseDe(painel)).toBe('https://cdn/base2.jpg');
    const painelSemId = await svc.setTranslationLayer(ep._id, 2, 'en', balao(2), '');
    expect(baseDe(painelSemId)).toBe('https://cdn/base3.jpg');
  });

  it('panelId malformado: 400, e nada e gravado', async () => {
    const ep = await episodioCom(2);
    await expect(svc.setTranslationLayer(ep._id, 0, 'en', balao(0), 'nao-e-um-id')).rejects.toMatchObject({ status: 400 });
    await expect(svc.setTranslationLayer(ep._id, 0, 'en', balao(0), { $ne: null })).rejects.toMatchObject({ status: 400 });
    expect((await lerPaineis(ep._id)).every(p => (p.translationLayers || []).length === 0)).toBe(true);
  });

  it('episodio antigo com painel sem _id gravado: o _id que o cliente viu foi inventado na leitura, entao vale o indice', async () => {
    const ep = await episodioCom(2);
    await Episode.collection.updateOne({ _id: ep._id }, { $unset: { 'panels.1._id': '' } });
    const inventado = String(new mongoose.Types.ObjectId());
    const painel = await svc.setTranslationLayer(ep._id, 1, 'en', balao(1), inventado);
    expect(baseDe(painel)).toBe('https://cdn/base2.jpg');
    // Mas com todos os _id gravados, um _id que nao existe e painel apagado.
    const ep2 = await episodioCom(2);
    await expect(svc.setTranslationLayer(ep2._id, 1, 'en', balao(1), inventado)).rejects.toMatchObject({ status: 404 });
  });
});
