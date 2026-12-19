/**
 * Anúncio que abre obra ou capítulo da Lorflux (projeto 805968 da 99, opção 2).
 *
 * GARANTE: o cadastro e a edição guardam o ID da obra e do capítulo (nunca a
 * URL), recusam capítulo de outra obra, capítulo sem obra, ID que não existe e
 * obra junto com link de fora; trocar a obra tira o capítulo antigo; a lista
 * pública leva o destino resolvido NA HORA (capítulo despublicado cai na obra,
 * obra despublicada ou apagada cai no catálogo) e não leva os IDs crus; o
 * anúncio com link de fora continua como antes; a busca de obras e a lista de
 * capítulos do seletor filtram e paginam (20 por página) e são só do admin.
 * NÃO GARANTE: a tela do seletor e o clique (tests/frontend/anuncioDestinoObra.test.tsx).
 */
const request = require('supertest');
const db = require('../helpers/db');
const auth = require('../helpers/auth');

let app, Ad, Series, Episode;
beforeAll(async () => {
  await db.connect();
  app = require('../../server');
  Ad = require('../../models/Ad');
  Series = require('../../models/Series');
  Episode = require('../../models/Episode');
  await auth.createUsers(app);
});
afterAll(async () => { await db.closeDatabase(); });
beforeEach(async () => { await Ad.deleteMany({}); await Series.deleteMany({}); await Episode.deleteMany({}); });

const admin = () => ({ Authorization: `Bearer ${auth.getToken('admin')}` });
const leitor = () => ({ Authorization: `Bearer ${auth.getToken('user')}` });
const criar = (b) => request(app).post('/api/admin/ads').set(admin()).send({ title: 'A', image_url: 'https://x.test/a.jpg', formato: 'banner', ...b });
const editar = (id, b) => request(app).put(`/api/admin/ads/${id}`).set(admin()).send(b);
const site = async () => (await request(app).get('/api/content/ads')).body;

async function obra(extra = {}) {
  return Series.create({ title: 'Obra', genre: 'Drama', content_type: 'hiqua', isPublished: true, ...extra });
}
async function capitulo(serie, n, extra = {}) {
  return Episode.create({ seriesId: serie._id, episode_number: n, title: `Capítulo ${n}`, status: 'published', ...extra });
}

describe('cadastro e edição do destino', () => {
  it('guarda o ID da obra e do capítulo, sem URL; a lista do admin mostra os nomes', async () => {
    const s = await obra({ title: 'Lua Vermelha' });
    const c = await capitulo(s, 3);
    const r = await criar({ obra_id: String(s._id), capitulo_id: String(c._id), link_url: '' });
    expect(r.status).toBe(201);
    expect(String(r.body.obra_id)).toBe(String(s._id));
    expect(String(r.body.capitulo_id)).toBe(String(c._id));
    expect(r.body.link_url || '').toBe('');
    const lista = (await request(app).get('/api/admin/ads').set(admin())).body;
    expect(lista[0].destino_rotulo).toEqual({ obra: 'Lua Vermelha', obraPublicada: true, capitulo: { title: 'Capítulo 3', episode_number: 3, publicado: true } });
  });

  it('recusa capítulo de outra obra, capítulo sem obra, ID inexistente ou malformado', async () => {
    const s1 = await obra();
    const s2 = await obra({ title: 'Outra' });
    const c2 = await capitulo(s2, 1);
    const r = await criar({ obra_id: String(s1._id), capitulo_id: String(c2._id) });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/não é da obra escolhida/);
    expect((await criar({ capitulo_id: String(c2._id) })).status).toBe(400);
    expect((await criar({ obra_id: '64b000000000000000000000' })).status).toBe(400);
    expect((await criar({ obra_id: 'lixo' })).status).toBe(400);
    expect((await criar({ obra_id: String(s1._id), capitulo_id: 'lixo' })).status).toBe(400);
    expect(await Ad.countDocuments()).toBe(0);
  });

  it('obra e link de fora juntos é 400, na criação e na edição', async () => {
    const s = await obra();
    const r = await criar({ obra_id: String(s._id), link_url: 'https://fora.test' });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/um lugar só/);
    const ad = (await criar({ obra_id: String(s._id) })).body;
    expect((await editar(ad._id, { link_url: 'https://fora.test' })).status).toBe(400);
  });

  it('escolher a obra na edição apaga o link de fora; tirar a obra tira o capítulo e libera o link', async () => {
    const s = await obra();
    const c = await capitulo(s, 1);
    const ad = (await criar({ link_url: 'https://fora.test' })).body;
    const r = await editar(ad._id, { obra_id: String(s._id), capitulo_id: String(c._id), link_url: '' });
    expect(r.status).toBe(200);
    expect(r.body.link_url).toBe('');
    const sem = await editar(ad._id, { obra_id: null, link_url: 'https://fora2.test' });
    expect(sem.status).toBe(200);
    expect(sem.body).toMatchObject({ obra_id: null, capitulo_id: null, link_url: 'https://fora2.test' });
  });

  it('trocar a obra sem mandar capítulo tira o capítulo antigo; mexer em outro campo não mexe no destino', async () => {
    const s1 = await obra();
    const s2 = await obra({ title: 'Outra' });
    const c1 = await capitulo(s1, 1);
    const ad = (await criar({ obra_id: String(s1._id), capitulo_id: String(c1._id) })).body;
    const t = await editar(ad._id, { title: 'Novo título' });
    expect(String(t.body.capitulo_id)).toBe(String(c1._id));
    const r = await editar(ad._id, { obra_id: String(s2._id) });
    expect(r.status).toBe(200);
    expect(String(r.body.obra_id)).toBe(String(s2._id));
    expect(r.body.capitulo_id).toBeNull();
  });
});

describe('revisão de 19/12: resposta com rótulo e destino apagado depois', () => {
  it('POST e PUT devolvem o rótulo do destino (ligar e desligar não pode apagá-lo da tela)', async () => {
    const s = await obra({ title: 'Lua Vermelha' });
    const c = await capitulo(s, 4);
    const criado = await criar({ obra_id: String(s._id), capitulo_id: String(c._id) });
    expect(criado.body.destino_rotulo).toMatchObject({ obra: 'Lua Vermelha', capitulo: { episode_number: 4 } });
    const desligado = await editar(criado.body._id, { isActive: false });
    expect(desligado.status).toBe(200);
    expect(desligado.body.destino_rotulo).toMatchObject({ obra: 'Lua Vermelha', capitulo: { episode_number: 4 } });
    expect(String(desligado.body.capitulo_id)).toBe(String(c._id));
  });

  it('obra e capítulo APAGADOS depois: editar os outros campos com o mesmo destino passa e não perde nada', async () => {
    const s = await obra();
    const c = await capitulo(s, 2);
    const ad = (await criar({ obra_id: String(s._id), capitulo_id: String(c._id) })).body;
    await Episode.deleteOne({ _id: c._id });
    const r1 = await editar(ad._id, { title: 'Novo', obra_id: String(s._id), capitulo_id: String(c._id), link_url: '' });
    expect(r1.status).toBe(200);
    expect(String(r1.body.capitulo_id)).toBe(String(c._id));
    expect(r1.body.destino_rotulo).toMatchObject({ obra: 'Obra', capitulo: null });
    await Series.deleteOne({ _id: s._id });
    const r2 = await editar(ad._id, { title: 'De novo', obra_id: String(s._id), capitulo_id: String(c._id), link_url: '' });
    expect(r2.status).toBe(200);
    expect(r2.body.destino_rotulo).toMatchObject({ obra: null, obraPublicada: false });
    // Escolher AGORA uma obra que não existe continua 400.
    expect((await editar(ad._id, { obra_id: '64b000000000000000000000' })).status).toBe(400);
    // E um capítulo apagado só passa se for o já salvo.
    const s2 = await obra({ title: 'Outra' });
    const c2 = await capitulo(s2, 1);
    await Episode.deleteOne({ _id: c2._id });
    expect((await editar(ad._id, { obra_id: String(s2._id), capitulo_id: String(c2._id) })).status).toBe(400);
  });
});

describe('lista pública: destino resolvido na hora', () => {
  it('capítulo publicado abre o capítulo; sem os IDs crus', async () => {
    const s = await obra({ content_type: 'vcine' });
    const c = await capitulo(s, 2);
    await criar({ obra_id: String(s._id), capitulo_id: String(c._id) });
    const [a] = await site();
    expect(a.destino).toEqual({ tipo: 'capitulo', seriesId: String(s._id), contentType: 'vcine', episodeId: String(c._id) });
    expect(a).not.toHaveProperty('obra_id');
    expect(a).not.toHaveProperty('capitulo_id');
  });

  it('capítulo despublicado ou apagado cai na obra', async () => {
    const s = await obra();
    const c = await capitulo(s, 2);
    await criar({ obra_id: String(s._id), capitulo_id: String(c._id) });
    await Episode.updateOne({ _id: c._id }, { status: 'draft' });
    expect((await site())[0].destino).toEqual({ tipo: 'obra', seriesId: String(s._id), contentType: 'hiqua' });
    await Episode.deleteOne({ _id: c._id });
    expect((await site())[0].destino.tipo).toBe('obra');
  });

  it('obra despublicada ou apagada cai no catálogo (página segura)', async () => {
    const s = await obra();
    await criar({ obra_id: String(s._id) });
    await Series.updateOne({ _id: s._id }, { isPublished: false });
    expect((await site())[0].destino).toEqual({ tipo: 'catalogo' });
    await Series.deleteOne({ _id: s._id });
    expect((await site())[0].destino).toEqual({ tipo: 'catalogo' });
  });

  it('anúncio de fora continua igual, sem destino interno', async () => {
    await criar({ link_url: 'https://fora.test' });
    const [a] = await site();
    expect(a.link_url).toBe('https://fora.test');
    expect(a).not.toHaveProperty('destino');
  });
});

describe('seletor: busca de obras e capítulos', () => {
  it('busca obras pelo título, sem diferenciar maiúscula, e pagina de 20 em 20', async () => {
    for (let i = 0; i < 25; i++) await obra({ title: `Saga ${String(i).padStart(2, '0')}` });
    await obra({ title: 'Lua (Vermelha)' });
    const p1 = (await request(app).get('/api/admin/ads/obras').query({ q: 'saga' }).set(admin())).body;
    expect(p1.itens).toHaveLength(20);
    expect(p1.temMais).toBe(true);
    const p2 = (await request(app).get('/api/admin/ads/obras').query({ q: 'saga', pagina: 2 }).set(admin())).body;
    expect(p2.itens).toHaveLength(5);
    expect(p2.temMais).toBe(false);
    // Caractere especial na busca não quebra (regex escapada).
    const lua = (await request(app).get('/api/admin/ads/obras').query({ q: '(Vermelha' }).set(admin())).body;
    expect(lua.itens.map(o => o.title)).toEqual(['Lua (Vermelha)']);
  });

  it('capítulos na ordem, busca por número ou título, 20 por página, com rascunho marcado', async () => {
    const s = await obra();
    for (let n = 30; n >= 1; n--) await capitulo(s, n, n === 30 ? { status: 'draft', title: 'Final' } : {});
    const p1 = (await request(app).get(`/api/admin/ads/obras/${s._id}/capitulos`).set(admin())).body;
    expect(p1.total).toBe(30);
    expect(p1.itens.map(c => c.episode_number).slice(0, 3)).toEqual([1, 2, 3]);
    expect(p1.temMais).toBe(true);
    const p2 = (await request(app).get(`/api/admin/ads/obras/${s._id}/capitulos`).query({ pagina: 2 }).set(admin())).body;
    expect(p2.itens).toHaveLength(10);
    expect(p2.itens[9]).toMatchObject({ episode_number: 30, publicado: false });
    const doze = (await request(app).get(`/api/admin/ads/obras/${s._id}/capitulos`).query({ q: '12' }).set(admin())).body;
    expect(doze.itens.map(c => c.episode_number)).toEqual([12]);
    const fim = (await request(app).get(`/api/admin/ads/obras/${s._id}/capitulos`).query({ q: 'fin' }).set(admin())).body;
    expect(fim.itens.map(c => c.title)).toEqual(['Final']);
    expect((await request(app).get('/api/admin/ads/obras/lixo/capitulos').set(admin())).status).toBe(404);
  });

  it('só o admin usa o seletor', async () => {
    expect((await request(app).get('/api/admin/ads/obras')).status).toBe(401);
    expect((await request(app).get('/api/admin/ads/obras').set(leitor())).status).toBe(403);
  });
});
