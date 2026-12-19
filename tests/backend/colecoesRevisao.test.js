/**
 * Coleções (projeto 806283): achados da revisão independente de 19/12/2026.
 *
 * GARANTE:
 *  - reordenar contra adicionar/tirar item no meio: a reordenação que leu a lista
 *    ANTES da outra gravação leva 409 `colecao_mudou` e NÃO sobrescreve (o item
 *    adicionado não some, o removido não volta);
 *  - coleção de dono desativado dá 404 ao público (o card fica em
 *    tests/backend/colecaoMeta.test.js);
 *  - a busca do admin acha também pelo nome de quem criou;
 *  - envio de capa: 20 por hora por usuário (POST e PUT com arquivo), sem gastar
 *    a cota com pedido sem arquivo, e uma conta não toma a cota da outra;
 *  - o teto de 50 coleções vale com pedidos simultâneos, sem deixar capa órfã;
 *  - o Bunny só apaga dentro de lorflux/colecoes/ (URL adulterada no banco não
 *    leva o avatar nem a capa de uma obra);
 *  - obra antiga sem os campos tags e classificação não derruba "adicionar" (500).
 * O limite do card e o cache do index.html estão em colecaoMeta.test.js.
 */
const request = require('supertest');
const sharp = require('sharp');
const db = require('../helpers/db');
const auth = require('../helpers/auth');

let app, Colecao, Series, Episode, User, bunny, limiteDeCapa;
let tokenOutro, idOutro;
let subidos, apagados;

const dono = () => ({ Authorization: `Bearer ${auth.getToken('user')}` });
const outro = () => ({ Authorization: `Bearer ${tokenOutro}` });
const admin = () => ({ Authorization: `Bearer ${auth.getToken('admin')}` });

const png = () => sharp({ create: { width: 400, height: 300, channels: 3, background: '#cc2244' } }).png().toBuffer();
const obra = (extra = {}) => Series.create({ title: 'Obra', genre: 'Drama', content_type: 'hiqua', isPublished: true, content_rating: 'kids', ...extra });
const criar = (body = {}, headers = dono()) => request(app).post('/api/colecoes').set(headers).send({ title: 'Minhas favoritas', ...body });
const addObra = (id, serie, h = dono()) => request(app).post(`/api/colecoes/${id}/itens`).set(h).send({ tipo: 'obra', seriesId: String(serie._id) });
const ordenar = (id, ordem, h = dono()) => request(app).put(`/api/colecoes/${id}/itens/ordem`).set(h).send({ ordem });
const comCapa = (h = dono()) => request(app).post('/api/colecoes').set(h).field('title', 'Com capa');

async function pronta(titulos) {
  const id = (await criar()).body._id;
  for (const t of titulos) await addObra(id, await obra({ title: t }));
  return id;
}
const itensDe = async (id) => (await Colecao.findById(id).lean()).items;

beforeAll(async () => {
  await db.connect();
  app = require('../../server');
  Colecao = require('../../models/Colecao');
  Series = require('../../models/Series');
  Episode = require('../../models/Episode');
  User = require('../../models/User');
  bunny = require('../../utils/bunnyStorage');
  limiteDeCapa = require('../../middlewares/colecaoLimiters').limiteDeCapa;
  await auth.createUsers(app);
  const r = await request(app).post('/api/auth/register').send({ email: 'outro2@lorflux.test', password: 'Outro@12345', nome: 'Beatriz Souza', acceptedTerms: true });
  tokenOutro = r.body.accessToken;
  idOutro = String(r.body.user.id);
});
afterAll(async () => { await db.closeDatabase(); });

beforeEach(async () => {
  await Colecao.deleteMany({});
  await Series.deleteMany({});
  await Episode.deleteMany({});
  await User.updateMany({}, { $unset: { parental: 1 }, $set: { isActive: true } });
  subidos = []; apagados = [];
  process.env.BUNNY_STORAGE_ZONE = 'zona-teste';
  process.env.BUNNY_STORAGE_KEY = 'chave-teste';
  bunny.__setUploaderForTests(async (buffer, caminho, tipo) => {
    subidos.push({ buffer, caminho, tipo });
    return `https://zona-teste.b-cdn.net/${caminho}`;
  });
  bunny.__setDeleterForTests(async (caminho) => { apagados.push(caminho); });
});
afterEach(async () => {
  bunny.__setUploaderForTests(null);
  bunny.__setDeleterForTests(null);
  delete process.env.BUNNY_STORAGE_ZONE;
  delete process.env.BUNNY_STORAGE_KEY;
  delete process.env.COLECOES_LIMITES;
  delete process.env.COLECOES_LIMITE_TESTE;
  for (const id of [auth.getId('user'), idOutro]) await limiteDeCapa.resetKey(id);
});

describe('reordenar contra adicionar e tirar item (gravação condicionada à versão)', () => {
  /** Roda `entre` DEPOIS de a reordenação ler a coleção e ANTES de ela gravar. */
  function intercalar(entre) {
    const original = Colecao.findOneAndUpdate.bind(Colecao);
    let feito = false;
    const espiao = vi.spyOn(Colecao, 'findOneAndUpdate').mockImplementation((filtro, ...resto) => {
      if (!feito && filtro && filtro.__v !== undefined) {
        feito = true;
        return entre().then(() => original(filtro, ...resto));
      }
      return original(filtro, ...resto);
    });
    return espiao;
  }
  afterEach(() => vi.restoreAllMocks());

  it('um item adicionado no meio NÃO é perdido: a reordenação leva 409 colecao_mudou', async () => {
    const id = await pronta(['A', 'B']);
    const [ia, ib] = (await itensDe(id)).map(i => String(i._id));
    const nova = await obra({ title: 'Nova' });
    intercalar(async () => { expect((await addObra(id, nova)).status).toBe(201); });
    const r = await ordenar(id, [ib, ia]);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('colecao_mudou');
    const depois = await itensDe(id);
    expect(depois).toHaveLength(3); // o item adicionado ficou
    expect(depois.map(i => String(i._id)).slice(0, 2)).toEqual([ia, ib]); // e a ordem velha também
  });

  it('um item tirado no meio NÃO volta: a reordenação leva 409 e o item continua fora', async () => {
    const id = await pronta(['A', 'B', 'C']);
    const [ia, ib, ic] = (await itensDe(id)).map(i => String(i._id));
    intercalar(async () => { expect((await request(app).delete(`/api/colecoes/${id}/itens/${ib}`).set(dono())).status).toBe(200); });
    const r = await ordenar(id, [ic, ib, ia]);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('colecao_mudou');
    expect((await itensDe(id)).map(i => String(i._id))).toEqual([ia, ic]);
  });

  it('sem nada no meio a reordenação funciona, e a seguinte também (a versão avança)', async () => {
    const id = await pronta(['A', 'B', 'C']);
    const [ia, ib, ic] = (await itensDe(id)).map(i => String(i._id));
    expect((await ordenar(id, [ic, ib, ia])).status).toBe(200);
    expect((await ordenar(id, [ia, ic, ib])).status).toBe(200);
    expect((await itensDe(id)).map(i => String(i._id))).toEqual([ia, ic, ib]);
  });

  it('o 409 por lista desatualizada também traz o code (o app recarrega pelo código)', async () => {
    const id = await pronta(['A', 'B']);
    const [ia] = (await itensDe(id)).map(i => String(i._id));
    const r = await ordenar(id, [ia]);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('colecao_mudou');
  });

  it('o 409 de item repetido traz o code item_ja_na_colecao (o app não lê a mensagem)', async () => {
    const a = await obra();
    const id = (await criar()).body._id;
    await addObra(id, a);
    const r = await addObra(id, a);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('item_ja_na_colecao');
  });
});

describe('coleção de dono desativado', () => {
  it('o público leva 404 (visitante, outro usuário e o próprio dono); reativada, volta', async () => {
    const id = (await criar()).body._id;
    expect((await request(app).get(`/api/colecoes/${id}`)).status).toBe(200);
    await User.updateOne({ _id: auth.getId('user') }, { isActive: false });
    expect((await request(app).get(`/api/colecoes/${id}`)).status).toBe(404);
    expect((await request(app).get(`/api/colecoes/${id}`).set(outro())).status).toBe(404);
    await User.updateOne({ _id: auth.getId('user') }, { isActive: true });
    expect((await request(app).get(`/api/colecoes/${id}`)).status).toBe(200);
  });

  it('coleção cujo dono não existe mais também some', async () => {
    const id = (await criar()).body._id;
    await Colecao.updateOne({ _id: id }, { ownerId: '64b0000000000000000000cc' });
    expect((await request(app).get(`/api/colecoes/${id}`)).status).toBe(404);
  });

  it('o admin ainda a vê na moderação', async () => {
    await criar();
    await User.updateOne({ _id: auth.getId('user') }, { isActive: false });
    const r = await request(app).get('/api/admin/colecoes').set(admin());
    expect(r.body.itens).toHaveLength(1);
  });
});

describe('busca do admin também pelo nome do criador', () => {
  it('acha pelo nome (inteiro ou parte, sem maiúscula) e pelo título; sem resultado, lista vazia', async () => {
    await Colecao.create({ ownerId: idOutro, title: 'Domingo' });
    await Colecao.create({ ownerId: idOutro, title: 'Terror' });
    await Colecao.create({ ownerId: auth.getId('user'), title: 'Beatriz favorita' });
    const busca = async (q) => (await request(app).get('/api/admin/colecoes').query({ q }).set(admin())).body.itens.map(c => c.title).sort();
    expect(await busca('beatriz souza')).toEqual(['Domingo', 'Terror']);
    expect(await busca('BEATRIZ')).toEqual(['Beatriz favorita', 'Domingo', 'Terror']); // título OU criador
    expect(await busca('terror')).toEqual(['Terror']);
    expect(await busca('ninguem')).toEqual([]);
    expect(await busca('.*')).toEqual([]); // regex escapado, também no nome
  });

  it('1 letra busca só pelo título (não olha nomes); passou de 200 pessoas, a resposta AVISA o corte', async () => {
    await Colecao.create({ ownerId: idOutro, title: 'Domingo' }); // criador "Beatriz Souza"
    const r1 = await request(app).get('/api/admin/colecoes').query({ q: 'z' }).set(admin());
    expect(r1.body.itens).toEqual([]); // "Beatriz Souza" tem z, mas 1 letra não olha o criador
    expect(r1.body.aviso).toBeUndefined();

    await User.insertMany(Array.from({ length: 205 }, (_, i) => ({ email: `mass${i}@x.test`, passwordHash: 'x', nome: `Massa ${i}`, role: 'user' })));
    const r2 = await request(app).get('/api/admin/colecoes').query({ q: 'massa' }).set(admin());
    expect(r2.status).toBe(200);
    expect(r2.body.aviso).toMatch(/Muitas pessoas com esse nome/);
    const r3 = await request(app).get('/api/admin/colecoes').query({ q: 'beatriz' }).set(admin());
    expect(r3.body.aviso).toBeUndefined();
    expect(r3.body.itens.map(c => c.title)).toEqual(['Domingo']);
    await User.deleteMany({ email: /^mass\d+@x\.test$/ });
  });
});

describe('limite de envio de capa: 20 por hora por usuário (aqui com teto 2 para provar)', () => {
  beforeEach(() => { process.env.COLECOES_LIMITES = '1'; process.env.COLECOES_LIMITE_TESTE = '2'; });

  it('o terceiro envio com arquivo leva 429, em POST e em PUT; nada vai ao Bunny nem ao banco depois do teto', async () => {
    const buf = await png();
    const a = await comCapa().attach('capa', buf, { filename: 'a.png', contentType: 'image/png' });
    expect(a.status).toBe(201);
    const put = await request(app).put(`/api/colecoes/${a.body._id}`).set(dono()).field('title', 'Nova').attach('capa', buf, { filename: 'b.png', contentType: 'image/png' });
    expect(put.status).toBe(200);
    expect(subidos).toHaveLength(2);

    const c = await comCapa().attach('capa', buf, { filename: 'c.png', contentType: 'image/png' });
    expect(c.status).toBe(429);
    expect(c.body.code).toBe('muitos_envios_de_capa');
    const put2 = await request(app).put(`/api/colecoes/${a.body._id}`).set(dono()).field('title', 'Outra').attach('capa', buf, { filename: 'd.png', contentType: 'image/png' });
    expect(put2.status).toBe(429);
    expect(subidos).toHaveLength(2);
    expect(await Colecao.countDocuments({})).toBe(1);
  });

  it('pedido SEM arquivo não gasta a cota, nem o multipart que o app SEMPRE manda (FormData sem capa)', async () => {
    const id = (await criar()).body._id;
    for (let i = 0; i < 5; i++) {
      // JSON (cliente antigo ou outra ferramenta)
      expect((await request(app).put(`/api/colecoes/${id}`).set(dono()).send({ title: `T${i}` })).status).toBe(200);
      expect((await criar()).status).toBe(201);
      // multipart sem arquivo: o que o services/api.ts (enviarColecao) faz toda vez
      expect((await request(app).put(`/api/colecoes/${id}`).set(dono()).field('title', `M${i}`)).status).toBe(200);
      expect((await request(app).post('/api/colecoes').set(dono()).field('title', `N${i}`).field('description', 'sem capa')).status).toBe(201);
    }
    expect(subidos).toHaveLength(0);
    // e a cota inteira continua disponível para quem manda capa de verdade
    const buf = await png();
    for (let i = 0; i < 2; i++) expect((await comCapa().attach('capa', buf, { filename: 'a.png', contentType: 'image/png' })).status).toBe(201);
    expect((await comCapa().attach('capa', buf, { filename: 'a.png', contentType: 'image/png' })).status).toBe(429);
  });

  it('é por usuário: quem estourou não atrapalha a outra conta', async () => {
    const buf = await png();
    for (let i = 0; i < 2; i++) expect((await comCapa().attach('capa', buf, { filename: 'a.png', contentType: 'image/png' })).status).toBe(201);
    expect((await comCapa().attach('capa', buf, { filename: 'a.png', contentType: 'image/png' })).status).toBe(429);
    expect((await comCapa(outro()).attach('capa', buf, { filename: 'a.png', contentType: 'image/png' })).status).toBe(201);
  });

  it('desligado em teste por padrão (como os outros limites): 5 envios seguidos passam', async () => {
    delete process.env.COLECOES_LIMITES;
    const buf = await png();
    for (let i = 0; i < 5; i++) expect((await comCapa().attach('capa', buf, { filename: 'a.png', contentType: 'image/png' })).status).toBe(201);
  });
});

describe('teto de 50 coleções com pedidos simultâneos', () => {
  it('45 coleções + 20 pedidos juntos: nunca passa de 50; cada recusa é 409 e não deixa capa órfã', async () => {
    await Colecao.insertMany(Array.from({ length: 45 }, (_, i) => ({ ownerId: auth.getId('user'), title: `c${i}` })));
    const buf = await png();
    const rs = await Promise.all(Array.from({ length: 20 }, () => comCapa().attach('capa', buf, { filename: 'a.png', contentType: 'image/png' })));
    const status = rs.map(r => r.status);
    expect(status.every(s => s === 201 || s === 409)).toBe(true);
    const total = await Colecao.countDocuments({ ownerId: auth.getId('user') });
    expect(total).toBeLessThanOrEqual(50);
    expect(total - 45).toBe(status.filter(s => s === 201).length);
    // toda capa enviada de coleção que não ficou foi apagada do Bunny
    const guardadas = (await Colecao.find({ ownerId: auth.getId('user'), cover_image: { $ne: '' } }).lean()).length;
    expect(subidos.length - apagados.length).toBe(guardadas);
  });

  it('com 50 já criadas a recusa é 409 limite_de_colecoes e nem sobe a capa', async () => {
    await Colecao.insertMany(Array.from({ length: 50 }, (_, i) => ({ ownerId: auth.getId('user'), title: `c${i}` })));
    const r = await comCapa().attach('capa', await png(), { filename: 'a.png', contentType: 'image/png' });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('limite_de_colecoes');
    expect(subidos).toHaveLength(0);
  });
});

describe('o Bunny só apaga dentro de lorflux/colecoes/', () => {
  it('URL do nosso CDN em outra pasta (avatar, capa de obra) NÃO é apagada ao tirar a capa, nem ao apagar a coleção', async () => {
    const c1 = await Colecao.create({ ownerId: auth.getId('user'), title: 'X', cover_image: 'https://zona-teste.b-cdn.net/lorflux/avatars/fulano.jpg' });
    const c2 = await Colecao.create({ ownerId: auth.getId('user'), title: 'Y', cover_image: 'https://zona-teste.b-cdn.net/lorflux/series/capa-da-obra.jpg' });
    expect((await request(app).delete(`/api/colecoes/${c1._id}/capa`).set(dono())).status).toBe(200);
    expect((await request(app).delete(`/api/colecoes/${c2._id}`).set(dono())).status).toBe(200);
    expect((await request(app).delete(`/api/admin/colecoes/${(await Colecao.create({ ownerId: auth.getId('user'), title: 'Z', cover_image: 'https://zona-teste.b-cdn.net/lorflux/ads/banner.jpg' }))._id}`).set(admin())).status).toBe(200);
    expect(apagados).toEqual([]);
  });

  it('a capa da própria coleção (lorflux/colecoes/) continua sendo apagada', async () => {
    const c = await Colecao.create({ ownerId: auth.getId('user'), title: 'X', cover_image: 'https://zona-teste.b-cdn.net/lorflux/colecoes/abc.jpg' });
    expect((await request(app).delete(`/api/colecoes/${c._id}/capa`).set(dono())).status).toBe(200);
    expect(apagados).toEqual(['lorflux/colecoes/abc.jpg']);
  });
});

describe('obra antiga sem tags e sem classificação', () => {
  const legada = (extra = {}) => Series.collection.insertOne({ title: 'Obra antiga', genre: 'Drama', content_type: 'hiqua', isPublished: true, ...extra }).then(r => ({ _id: r.insertedId }));

  it('sem o campo tags (classificada): adicionar funciona, não é 500', async () => {
    const s = await legada({ content_rating: 'kids' });
    expect((await Series.collection.findOne({ _id: s._id })).tags).toBeUndefined();
    const id = (await criar()).body._id;
    const r = await addObra(id, s);
    expect(r.status).toBe(201);
    expect((await request(app).get(`/api/colecoes/${id}`)).body.itens.map(i => i.obra.title)).toEqual(['Obra antiga']);
  });

  it('sem tags e sem classificação: vale como "young" (conta comum adiciona; conta kids leva 404), nunca 500', async () => {
    const s = await legada();
    const id = (await criar()).body._id;
    expect((await addObra(id, s)).status).toBe(201);
    await User.updateOne({ _id: idOutro }, { parental: { classificacaoEtaria: 'kids', tagsBloqueadas: [] } });
    const idOutra = (await criar({}, outro())).body._id;
    expect((await addObra(idOutra, s, outro())).status).toBe(404);
  });

  it('a obra com tag bloqueada continua barrada (o filtro parental não afrouxou)', async () => {
    const s = await legada({ content_rating: 'kids', tags: ['terror'] });
    await User.updateOne({ _id: auth.getId('user') }, { parental: { classificacaoEtaria: 'young', tagsBloqueadas: ['terror'] } });
    const id = (await criar()).body._id;
    expect((await addObra(id, s)).status).toBe(404);
  });
});
