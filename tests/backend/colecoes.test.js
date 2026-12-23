/**
 * Coleções de obras e capítulos (projeto 806283 da 99, 19/12/2026).
 *
 * GARANTE (cada bloco abaixo é uma regra dita ao cliente):
 *  - qualquer usuário cadastrado cria, com título, descrição e capa; visitante não;
 *  - só o DONO edita, reordena, tira item, troca a capa e apaga; outro usuário e
 *    até o administrador levam 403 (o admin só modera: capa e coleção);
 *  - obras inteiras e capítulos de obras DIFERENTES na mesma coleção, na ordem;
 *    sem repetir o mesmo item; obra ou capítulo que não está no ar não entra;
 *  - capa: JPG, PNG ou WebP até 5 MB, conferida pelo conteúdo, normalizada para
 *    JPEG 1200x630 e enviada pelo mesmo caminho da foto de perfil;
 *  - a tela pública traz criador, capa e itens, e NUNCA mídia: nenhum painel,
 *    vídeo ou áudio sai na resposta, nem de item Premium;
 *  - a coleção NUNCA libera conteúdo pago: capítulo Premium, obra Premium e obra
 *    fechada continuam barrados no fluxo normal da obra com a coleção montada,
 *    e a classificação etária e o controle dos pais seguem escondendo o item;
 *  - obra ou capítulo apagado/despublicado não quebra a coleção: some para o
 *    público e aparece como indisponível para o dono, que o remove;
 *  - moderação: o admin lista, tira a capa ou apaga a coleção, com registro;
 *  - LGPD: a exportação traz as coleções e a exclusão da conta as apaga.
 * NÃO GARANTE: o card nas redes (tests/backend/colecaoMeta.test.js) nem as telas
 * (tests/frontend/colecoes*.test.tsx).
 */
const request = require('supertest');
const sharp = require('sharp');
const db = require('../helpers/db');
const auth = require('../helpers/auth');

let app, Colecao, Series, Episode, User, AdminLog, bunny;
let tokenOutro, idOutro;
let subidos, apagados;

const dono = () => ({ Authorization: `Bearer ${auth.getToken('user')}` });
const outro = () => ({ Authorization: `Bearer ${tokenOutro}` });
const admin = () => ({ Authorization: `Bearer ${auth.getToken('admin')}` });
const premium = () => ({ Authorization: `Bearer ${auth.getToken('premium')}` });

async function png(w = 400, h = 300) {
  return sharp({ create: { width: w, height: h, channels: 3, background: '#cc2244' } }).png().toBuffer();
}

async function obra(extra = {}) {
  return Series.create({ title: 'Obra', genre: 'Drama', content_type: 'hiqua', isPublished: true, content_rating: 'kids', ...extra });
}
async function cap(serie, n, extra = {}) {
  return Episode.create({ seriesId: serie._id, episode_number: n, title: `Capítulo ${n}`, status: 'published', ...extra });
}
const criar = (body = {}, headers = dono()) => request(app).post('/api/colecoes').set(headers).send({ title: 'Minhas favoritas', ...body });
async function colecaoPronta(extra = {}) {
  const r = await criar(extra);
  expect(r.status).toBe(201);
  return r.body._id;
}
const addObra = (id, serie, h = dono()) => request(app).post(`/api/colecoes/${id}/itens`).set(h).send({ tipo: 'obra', seriesId: String(serie._id) });
const addCap = (id, serie, ep, h = dono()) => request(app).post(`/api/colecoes/${id}/itens`).set(h).send({ tipo: 'capitulo', seriesId: String(serie._id), episodeId: String(ep._id) });
const ver = (id, h = {}) => request(app).get(`/api/colecoes/${id}`).set(h);

beforeAll(async () => {
  await db.connect();
  app = require('../../server');
  Colecao = require('../../models/Colecao');
  Series = require('../../models/Series');
  Episode = require('../../models/Episode');
  User = require('../../models/User');
  AdminLog = require('../../models/AdminLog');
  bunny = require('../../utils/bunnyStorage');
  await auth.createUsers(app);
  const r = await request(app).post('/api/auth/register').send({ email: 'outro@lorflux.test', password: 'Outro@12345', nome: 'Outra Pessoa', acceptedTerms: true });
  tokenOutro = r.body.accessToken;
  idOutro = String(r.body.user.id);
});
afterAll(async () => { await db.closeDatabase(); });

beforeEach(async () => {
  await Colecao.deleteMany({});
  await Series.deleteMany({});
  await Episode.deleteMany({});
  await AdminLog.deleteMany({});
  await User.updateMany({}, { $unset: { parental: 1 } });
  subidos = []; apagados = [];
  process.env.BUNNY_STORAGE_ZONE = 'zona-teste';
  process.env.BUNNY_STORAGE_KEY = 'chave-teste';
  bunny.__setUploaderForTests(async (buffer, caminho, tipo) => {
    subidos.push({ buffer, caminho, tipo });
    return `https://zona-teste.b-cdn.net/${caminho}`;
  });
  bunny.__setDeleterForTests(async (caminho) => { apagados.push(caminho); });
});
afterEach(() => {
  bunny.__setUploaderForTests(null);
  bunny.__setDeleterForTests(null);
  delete process.env.BUNNY_STORAGE_ZONE;
  delete process.env.BUNNY_STORAGE_KEY;
});

describe('criação', () => {
  it('visitante não cria; usuário cadastrado cria com título e descrição', async () => {
    expect((await request(app).post('/api/colecoes').send({ title: 'X' })).status).toBe(401);
    const r = await criar({ description: 'Leituras de domingo' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ title: 'Minhas favoritas', description: 'Leituras de domingo', cover_image: '', total: 0 });
    const doc = await Colecao.findById(r.body._id).lean();
    expect(String(doc.ownerId)).toBe(auth.getId('user'));
  });

  it('um usuário pode ter várias coleções; "minhas" traz só as dele', async () => {
    await criar({ title: 'A' });
    await criar({ title: 'B' });
    await criar({ title: 'C' }, outro());
    const r = await request(app).get('/api/colecoes/minhas').set(dono());
    expect(r.body.map(c => c.title).sort()).toEqual(['A', 'B']);
    expect((await request(app).get('/api/colecoes/minhas')).status).toBe(401);
  });

  it('título obrigatório e com limite; descrição com limite; texto que não é texto é 400', async () => {
    expect((await criar({ title: '   ' })).status).toBe(400);
    expect((await criar({ title: 'x'.repeat(81) })).status).toBe(400);
    expect((await criar({ title: 'x'.repeat(80) })).status).toBe(201);
    expect((await criar({ description: 'd'.repeat(501) })).status).toBe(400);
    expect((await criar({ title: { $ne: 1 } })).status).toBe(400);
    expect(await Colecao.countDocuments()).toBe(1);
  });

  it('limite de 50 coleções por usuário', async () => {
    await Colecao.insertMany(Array.from({ length: 50 }, (_, i) => ({ ownerId: auth.getId('user'), title: `c${i}` })));
    const r = await criar();
    expect(r.status).toBe(409);
    expect((await criar({}, outro())).status).toBe(201);
  });
});

describe('capa', () => {
  const enviar = (rota, buffer, nome, tipo, metodo = 'post', campos = { title: 'Com capa' }) => {
    let r = request(app)[metodo](rota).set(dono());
    for (const [k, v] of Object.entries(campos)) r = r.field(k, v);
    return r.attach('capa', buffer, { filename: nome, contentType: tipo });
  };

  it('PNG vira JPEG 1200x630 e sobe pelo mesmo Bunny Storage da foto de perfil', async () => {
    const r = await enviar('/api/colecoes', await png(), 'capa.png', 'image/png');
    expect(r.status).toBe(201);
    expect(subidos).toHaveLength(1);
    expect(subidos[0].tipo).toBe('image/jpeg');
    expect(subidos[0].caminho).toMatch(new RegExp(`^lorflux/colecoes/${auth.getId('user')}-[a-z0-9]+\\.jpg$`));
    const meta = await sharp(subidos[0].buffer).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['jpeg', 1200, 630]);
    expect(r.body.cover_image).toBe(`https://zona-teste.b-cdn.net/${subidos[0].caminho}`);
  });

  it('aceita JPG e WebP', async () => {
    const jpg = await sharp({ create: { width: 50, height: 50, channels: 3, background: '#112233' } }).jpeg().toBuffer();
    const webp = await sharp({ create: { width: 50, height: 50, channels: 3, background: '#112233' } }).webp().toBuffer();
    expect((await enviar('/api/colecoes', jpg, 'a.jpg', 'image/jpeg')).status).toBe(201);
    expect((await enviar('/api/colecoes', webp, 'a.webp', 'image/webp')).status).toBe(201);
  });

  it('recusa tipo que não é JPG/PNG/WebP, arquivo disfarçado, imagem corrompida e arquivo grande; nada é criado nem enviado', async () => {
    const gif = await sharp({ create: { width: 10, height: 10, channels: 3, background: '#fff' } }).gif().toBuffer();
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>');
    const casos = [
      ['pdf', Buffer.from('%PDF-1.4'), 'a.pdf', 'application/pdf', /JPG, PNG ou WebP/],
      ['gif declarado como gif', gif, 'a.gif', 'image/gif', /JPG, PNG ou WebP/],
      ['gif disfarçado de png', gif, 'a.png', 'image/png', /JPG, PNG ou WebP/],
      ['svg disfarçado de png', svg, 'a.png', 'image/png', /JPG, PNG ou WebP/],
      ['texto disfarçado de jpg', Buffer.from('não sou imagem'), 'a.jpg', 'image/jpeg', /JPG, PNG ou WebP/],
      ['png cortado ao meio', (await png()).subarray(0, 40), 'a.png', 'image/png', /JPG, PNG ou WebP/],
      ['6 MB', Buffer.alloc(6 * 1024 * 1024, 1), 'a.png', 'image/png', /5 MB/],
    ];
    for (const [nome, buf, arq, tipo, msg] of casos) {
      const r = await enviar('/api/colecoes', buf, arq, tipo);
      expect([nome, r.status]).toEqual([nome, 400]);
      expect(r.body.error).toMatch(msg);
    }
    expect(await Colecao.countDocuments()).toBe(0);
    expect(subidos).toHaveLength(0);
  });

  it('sem armazenamento configurado a capa dá 503 e a coleção não é criada', async () => {
    bunny.__setUploaderForTests(null);
    delete process.env.BUNNY_STORAGE_ZONE;
    delete process.env.BUNNY_STORAGE_KEY;
    const r = await enviar('/api/colecoes', await png(), 'a.png', 'image/png');
    expect(r.status).toBe(503);
    expect(await Colecao.countDocuments()).toBe(0);
  });

  it('trocar a capa apaga a antiga do Bunny; tirar a capa também; só o dono', async () => {
    const id = (await enviar('/api/colecoes', await png(), 'a.png', 'image/png')).body._id;
    const primeira = subidos[0].caminho;
    const troca = await enviar(`/api/colecoes/${id}`, await png(300, 300), 'b.png', 'image/png', 'put', {});
    expect(troca.status).toBe(200);
    expect(subidos).toHaveLength(2);
    expect(apagados).toEqual([primeira]);
    expect(troca.body.cover_image).toContain(subidos[1].caminho);

    expect((await request(app).delete(`/api/colecoes/${id}/capa`).set(outro())).status).toBe(403);
    expect(apagados).toEqual([primeira]);
    const tirou = await request(app).delete(`/api/colecoes/${id}/capa`).set(dono());
    expect(tirou.status).toBe(200);
    expect(tirou.body.cover_image).toBe('');
    expect(apagados).toEqual([primeira, subidos[1].caminho]);
  });

  it('trocar a capa nunca sobrescreve o arquivo (caminho novo) e a tela pública traz uma versao nova para o link', async () => {
    const id = (await enviar('/api/colecoes', await png(), 'a.png', 'image/png')).body._id;
    const antes = (await request(app).get(`/api/colecoes/${id}`)).body;
    expect(antes.versao).toMatch(/^\d{13}$/);
    await new Promise(r => setTimeout(r, 15));
    await enviar(`/api/colecoes/${id}`, await png(300, 300), 'b.png', 'image/png', 'put', {});
    expect(subidos[1].caminho).not.toBe(subidos[0].caminho);
    const depois = (await request(app).get(`/api/colecoes/${id}`)).body;
    expect(depois.cover_image).not.toBe(antes.cover_image);
    expect(depois.versao).not.toBe(antes.versao);
  });

  it('editar só o texto mantém a capa', async () => {
    const id = (await enviar('/api/colecoes', await png(), 'a.png', 'image/png')).body._id;
    const r = await request(app).put(`/api/colecoes/${id}`).set(dono()).send({ title: 'Novo título', description: 'Nova' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ title: 'Novo título', description: 'Nova' });
    expect(r.body.cover_image).toContain('lorflux/colecoes/');
    expect(apagados).toHaveLength(0);
  });
});

describe('só o dono mexe na coleção', () => {
  it('outro usuário, o administrador e o visitante não editam, reordenam, tiram item, trocam a capa nem apagam', async () => {
    const s = await obra();
    const id = await colecaoPronta();
    const r1 = await addObra(id, s);
    const itemId = (await Colecao.findById(id).lean()).items[0]._id;
    expect(r1.status).toBe(201);

    for (const [quem, headers, esperado] of [['outro usuário', outro(), 403], ['admin', admin(), 403], ['visitante', {}, 401]]) {
      const tentativas = [
        request(app).put(`/api/colecoes/${id}`).set(headers).send({ title: 'invadida' }),
        request(app).delete(`/api/colecoes/${id}`).set(headers),
        request(app).delete(`/api/colecoes/${id}/capa`).set(headers),
        request(app).post(`/api/colecoes/${id}/itens`).set(headers).send({ tipo: 'obra', seriesId: String(s._id) }),
        request(app).put(`/api/colecoes/${id}/itens/ordem`).set(headers).send({ ordem: [String(itemId)] }),
        request(app).delete(`/api/colecoes/${id}/itens/${itemId}`).set(headers),
      ];
      for (const t of tentativas) {
        const r = await t;
        expect([quem, r.status]).toEqual([quem, esperado]);
      }
    }
    const doc = await Colecao.findById(id).lean();
    expect(doc.title).toBe('Minhas favoritas');
    expect(doc.items).toHaveLength(1);
  });

  it('o dono edita e apaga; depois disso o link deixa de abrir', async () => {
    const id = await colecaoPronta();
    expect((await request(app).put(`/api/colecoes/${id}`).set(dono()).send({ title: 'Outro nome' })).body.title).toBe('Outro nome');
    expect((await request(app).put(`/api/colecoes/${id}`).set(dono()).send({ title: '' })).status).toBe(400);
    expect((await request(app).delete(`/api/colecoes/${id}`).set(dono())).status).toBe(200);
    expect((await ver(id)).status).toBe(404);
  });
});

describe('itens: obras inteiras e capítulos de obras diferentes, na ordem', () => {
  it('monta a lista misturando obras e capítulos de obras diferentes', async () => {
    const a = await obra({ title: 'Lua Vermelha' });
    const b = await obra({ title: 'Mar Aberto', content_type: 'vcine' });
    const c = await obra({ title: 'Terceira' });
    const capB = await cap(b, 7);
    const capA = await cap(a, 2);
    const id = await colecaoPronta();
    expect((await addObra(id, c)).status).toBe(201);
    expect((await addCap(id, b, capB)).status).toBe(201);
    expect((await addCap(id, a, capA)).status).toBe(201);
    expect((await addObra(id, a)).status).toBe(201);

    const r = await ver(id);
    expect(r.body.itens.map(i => [i.tipo, i.obra.title, i.capitulo && i.capitulo.numero])).toEqual([
      ['obra', 'Terceira', null], ['capitulo', 'Mar Aberto', 7], ['capitulo', 'Lua Vermelha', 2], ['obra', 'Lua Vermelha', null],
    ]);
    expect(r.body.itens[1]).toMatchObject({ contentType: 'vcine', seriesId: String(b._id) });
    expect(r.body.itens[1].capitulo._id).toBe(String(capB._id));
  });

  it('o mesmo item não entra duas vezes (obra e capítulo da mesma obra são itens diferentes)', async () => {
    const a = await obra();
    const ep = await cap(a, 1);
    const id = await colecaoPronta();
    expect((await addObra(id, a)).status).toBe(201);
    expect((await addObra(id, a)).status).toBe(409);
    expect((await addCap(id, a, ep)).status).toBe(201);
    expect((await addCap(id, a, ep)).status).toBe(409);
    expect((await Colecao.findById(id).lean()).items).toHaveLength(2);
  });

  it('dois pedidos iguais ao mesmo tempo gravam um item só', async () => {
    const a = await obra();
    const id = await colecaoPronta();
    const rs = await Promise.all([addObra(id, a), addObra(id, a), addObra(id, a)]);
    expect(rs.map(r => r.status).sort()).toEqual([201, 409, 409]);
    expect((await Colecao.findById(id).lean()).items).toHaveLength(1);
  });

  it('recusa o que não está no ar ou não existe: rascunho, capítulo em rascunho, capítulo de outra obra, id malformado', async () => {
    const a = await obra();
    const rascunho = await obra({ isPublished: false });
    const b = await obra({ title: 'B' });
    const epRascunho = await cap(a, 1, { status: 'draft' });
    const epDeB = await cap(b, 1);
    const id = await colecaoPronta();
    expect((await addObra(id, rascunho)).status).toBe(404);
    expect((await addCap(id, a, epRascunho)).status).toBe(404);
    const outraObra = await addCap(id, a, epDeB);
    expect(outraObra.status).toBe(400);
    expect(outraObra.body.error).toMatch(/não é da obra escolhida/);
    const r = (corpo) => request(app).post(`/api/colecoes/${id}/itens`).set(dono()).send(corpo);
    expect((await r({ tipo: 'obra', seriesId: 'lixo' })).status).toBe(404);
    expect((await r({ tipo: 'obra', seriesId: '64b000000000000000000000' })).status).toBe(404);
    expect((await r({ tipo: 'capitulo', seriesId: String(a._id), episodeId: 'lixo' })).status).toBe(404);
    expect((await r({ tipo: 'playlist', seriesId: String(a._id) })).status).toBe(400);
    expect((await r({ tipo: { $ne: 1 }, seriesId: String(a._id) })).status).toBe(400);
    expect((await Colecao.findById(id).lean()).items).toHaveLength(0);
  });

  it('obra escondida pela classificação do próprio usuário não entra (404, não confirma que existe)', async () => {
    const adulta = await obra({ content_rating: 'young' });
    await User.findByIdAndUpdate(auth.getId('user'), { 'parental.classificacaoEtaria': 'kids' });
    const id = await colecaoPronta();
    expect((await addObra(id, adulta)).status).toBe(404);
  });

  it('limite de 200 itens por coleção', async () => {
    const a = await obra();
    const id = await colecaoPronta();
    await Colecao.updateOne({ _id: id }, { $set: { items: Array.from({ length: 200 }, () => ({ tipo: 'obra', seriesId: '64b0000000000000000000aa' })) } });
    const r = await addObra(id, a);
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/200/);
  });

  it('reordenar: o dono muda a ordem; lista incompleta, repetida ou com item alheio é recusada', async () => {
    const [a, b, c] = [await obra({ title: 'A' }), await obra({ title: 'B' }), await obra({ title: 'C' })];
    const id = await colecaoPronta();
    for (const s of [a, b, c]) await addObra(id, s);
    const [ia, ib, ic] = (await Colecao.findById(id).lean()).items.map(i => String(i._id));
    const ordenar = (ordem, h = dono()) => request(app).put(`/api/colecoes/${id}/itens/ordem`).set(h).send({ ordem });

    expect((await ordenar([ic, ia, ib])).status).toBe(200);
    expect((await ver(id)).body.itens.map(i => i.obra.title)).toEqual(['C', 'A', 'B']);
    expect((await ordenar([ia, ib])).status).toBe(409);
    expect((await ordenar([ia, ia, ib])).status).toBe(409);
    expect((await ordenar([ia, ib, '64b0000000000000000000bb'])).status).toBe(409);
    expect((await ordenar('abc')).status).toBe(400);
    expect((await ordenar([ia, ib, ic], outro())).status).toBe(403);
    expect((await ver(id)).body.itens.map(i => i.obra.title)).toEqual(['C', 'A', 'B']);
  });

  it('tirar item: o dono tira um; item que não existe é 404; a coleção segue com os outros', async () => {
    const [a, b] = [await obra({ title: 'A' }), await obra({ title: 'B' })];
    const id = await colecaoPronta();
    await addObra(id, a); await addObra(id, b);
    const [ia] = (await Colecao.findById(id).lean()).items.map(i => String(i._id));
    expect((await request(app).delete(`/api/colecoes/${id}/itens/${ia}`).set(dono())).body.total).toBe(1);
    expect((await request(app).delete(`/api/colecoes/${id}/itens/${ia}`).set(dono())).status).toBe(404);
    expect((await ver(id)).body.itens.map(i => i.obra.title)).toEqual(['B']);
  });
});

describe('tela pública da coleção', () => {
  it('o visitante vê capa, título, descrição, criador e itens, sem conta', async () => {
    const a = await obra({ title: 'Lua Vermelha', cover_image: 'https://cdn.test/lua.jpg' });
    const id = (await request(app).post('/api/colecoes').set(dono())
      .field('title', 'Para ler à noite').field('description', 'Minhas escolhas')
      .attach('capa', await png(), { filename: 'c.png', contentType: 'image/png' })).body._id;
    await addObra(id, a);
    const r = await ver(id);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ _id: id, title: 'Para ler à noite', description: 'Minhas escolhas', ehDono: false, criador: { nome: 'Regular User' } });
    expect(r.body.cover_image).toContain('lorflux/colecoes/');
    expect(r.body.itens[0]).toMatchObject({ tipo: 'obra', obra: { title: 'Lua Vermelha', cover_image: 'https://cdn.test/lua.jpg' }, pago: false });
    expect((await ver(id, dono())).body.ehDono).toBe(true);
    expect((await ver(id, outro())).body.ehDono).toBe(false);
  });

  it('não vaza nem e-mail do criador nem dados da conta', async () => {
    const id = await colecaoPronta();
    const texto = JSON.stringify((await ver(id)).body);
    expect(texto).not.toContain('user@lorflux.test');
    expect(texto).not.toContain('passwordHash');
    expect(texto).not.toContain(auth.getId('user'));
  });

  it('coleção que não existe ou id malformado dá 404', async () => {
    expect((await ver('64b000000000000000000000')).status).toBe(404);
    expect((await ver('lixo')).status).toBe(404);
  });

  it('item Premium aparece como vitrine (título e cadeado) e NUNCA leva painel, vídeo ou áudio', async () => {
    const paga = await obra({ title: 'Paga', isPremium: true, content_type: 'hqcine' });
    const mista = await obra({ title: 'Mista' });
    const epPago = await cap(mista, 3, {
      isPremium: true,
      video_url: 'https://vz.test/SEGREDO-video/playlist.m3u8', bunnyVideoId: 'SEGREDO-guid',
      audioTrack1Url: 'https://cdn.test/SEGREDO-audio.mp3',
      panels: [{ image_url: 'https://cdn.test/SEGREDO-painel.jpg', order: 0, translationLayers: [{ language: 'en', imageUrl: 'https://cdn.test/SEGREDO-en.png' }] }],
    });
    const id = await colecaoPronta();
    await addObra(id, paga); await addCap(id, mista, epPago);

    for (const headers of [{}, dono(), premium(), admin()]) {
      const r = await ver(id, headers);
      expect(r.body.itens.map(i => i.pago)).toEqual([true, true]);
      const texto = JSON.stringify(r.body);
      expect(texto).not.toContain('SEGREDO');
      expect(texto).not.toMatch(/panels|video_url|bunnyVideoId|audioTrack|translationLayers/);
    }
  });
});

describe('a coleção nunca libera conteúdo pago (o fluxo de abrir é o de sempre)', () => {
  it('capítulo Premium dentro da coleção: visitante e conta sem assinatura continuam barrados; assinante abre', async () => {
    const s = await obra({ title: 'Mista' });
    const epPago = await cap(s, 5, { isPremium: true, panels: [{ image_url: 'https://cdn.test/painel-pago.jpg', order: 0 }] });
    const epGratis = await cap(s, 1, { panels: [{ image_url: 'https://cdn.test/painel-livre.jpg', order: 0 }] });
    const id = await colecaoPronta();
    await addCap(id, s, epPago); await addCap(id, s, epGratis);
    const item = (await ver(id)).body.itens[0];
    expect(item.capitulo._id).toBe(String(epPago._id));

    const abrir = (h) => request(app).get(`/api/content/episodes/${item.capitulo._id}`).set(h);
    const visitante = await abrir({});
    expect(visitante.status).toBe(403);
    expect(visitante.body.code).toBe('login_necessario');
    expect(JSON.stringify(visitante.body)).not.toContain('painel-pago');
    const semAssinatura = await abrir(outro());
    expect(semAssinatura.status).toBe(403);
    expect(semAssinatura.body.code).toBe('assinatura_necessaria');
    expect(JSON.stringify(semAssinatura.body)).not.toContain('painel-pago');
    expect((await abrir(premium())).status).toBe(200);
    // O capítulo gratuito da mesma coleção abre para todos.
    expect((await request(app).get(`/api/content/episodes/${epGratis._id}`)).status).toBe(200);
    // E a lista de capítulos da obra, que o leitor busca antes de abrir, segue sem a mídia do pago.
    const lista = await request(app).get(`/api/content/series/${s._id}/episodes`).set(outro());
    const pago = lista.body.find(e => e._id === String(epPago._id));
    expect(pago.bloqueio).toBe('assinatura_necessaria');
    expect(pago.panels).toEqual([]);
  });

  it('obra Premium e obra fechada (Bilhete): o 403 continua, com a oferta do bilhete', async () => {
    const paga = await obra({ title: 'Fechada', isPremium: true, isFechada: true, bilhetePrecoCents: 990 });
    const ep = await cap(paga, 1, { panels: [{ image_url: 'https://cdn.test/painel-obra-paga.jpg', order: 0 }] });
    const id = await colecaoPronta();
    await addObra(id, paga); await addCap(id, paga, ep);
    const r = await request(app).get(`/api/content/episodes/${ep._id}`).set(outro());
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('assinatura_necessaria');
    expect(r.body.obra.bilhete).toEqual({ seriesId: String(paga._id), priceCents: 990 });
    expect(JSON.stringify(r.body)).not.toContain('painel-obra-paga');
    expect((await ver(id, outro())).body.itens.every(i => i.pago)).toBe(true);
  });

  it('classificação etária e controle dos pais: item que o leitor não pode ver some da coleção', async () => {
    const livre = await obra({ title: 'Livre', content_rating: 'kids' });
    const teen = await obra({ title: 'Teen', content_rating: 'teen' });
    const adulta = await obra({ title: 'Adulta', content_rating: 'young' });
    const semClasse = await obra({ title: 'Sem classe', content_rating: null });
    const bloqueada = await obra({ title: 'Com tag', content_rating: 'kids', tags: ['terror'] });
    const id = await colecaoPronta();
    for (const s of [livre, teen, adulta, semClasse, bloqueada]) await Colecao.updateOne({ _id: id }, { $push: { items: { tipo: 'obra', seriesId: s._id } } });
    const titulos = async (h) => (await ver(id, h)).body.itens.map(i => i.obra.title);

    // visitante enxerga só até Teen (regra da Fase 6)
    expect(await titulos({})).toEqual(['Livre', 'Teen', 'Com tag']);
    // conta sem restrição vê tudo
    expect(await titulos(outro())).toEqual(['Livre', 'Teen', 'Adulta', 'Sem classe', 'Com tag']);
    // perfil kids e tag bloqueada
    await User.findByIdAndUpdate(idOutro, { 'parental.classificacaoEtaria': 'kids', 'parental.tagsBloqueadas': ['terror'] });
    expect(await titulos(outro())).toEqual(['Livre']);
    await User.findByIdAndUpdate(idOutro, { 'parental.classificacaoEtaria': 'young', 'parental.tagsBloqueadas': ['terror'] });
    expect(await titulos(outro())).toEqual(['Livre', 'Teen', 'Adulta', 'Sem classe']);
    // admin enxerga tudo
    expect(await titulos(admin())).toHaveLength(5);
  });
});

describe('obra ou capítulo que saiu do ar não quebra a coleção', () => {
  async function montar() {
    const a = await obra({ title: 'A' });
    const b = await obra({ title: 'B' });
    const c = await obra({ title: 'C' });
    const capB = await cap(b, 1);
    const capC = await cap(c, 1);
    const id = await colecaoPronta();
    await addObra(id, a); await addCap(id, b, capB); await addCap(id, c, capC);
    return { a, b, c, capB, capC, id };
  }

  it('obra apagada, capítulo apagado e obra despublicada somem para o público, que continua recebendo 200', async () => {
    const { a, c, capB, id } = await montar();
    await Series.deleteOne({ _id: a._id });
    await Episode.deleteOne({ _id: capB._id });
    await Series.updateOne({ _id: c._id }, { isPublished: false });
    const r = await ver(id);
    expect(r.status).toBe(200);
    expect(r.body.itens).toEqual([]);
    expect(r.body.title).toBe('Minhas favoritas');
  });

  it('capítulo despublicado e obra que continua no ar: só o capítulo some', async () => {
    const { capC, id } = await montar();
    await Episode.updateOne({ _id: capC._id }, { status: 'draft' });
    expect((await ver(id)).body.itens.map(i => i.obra.title)).toEqual(['A', 'B']);
  });

  it('o dono vê o que saiu do ar como "indisponível", sem título, e consegue tirar', async () => {
    const { a, id } = await montar();
    await Series.deleteOne({ _id: a._id });
    const r = await ver(id, dono());
    expect(r.status).toBe(200);
    expect(r.body.itens).toHaveLength(3);
    const quebrado = r.body.itens[0];
    expect(quebrado.indisponivel).toBe(true);
    expect(Object.keys(quebrado).sort()).toEqual(['_id', 'indisponivel', 'tipo']);
    expect((await request(app).delete(`/api/colecoes/${id}/itens/${quebrado._id}`).set(dono())).status).toBe(200);
    expect((await ver(id, dono())).body.itens).toHaveLength(2);
  });

  it('o capítulo que passou para outra obra (dado quebrado) não aparece como se fosse da obra do item', async () => {
    const { b, c, capB, id } = await montar();
    await Episode.updateOne({ _id: capB._id }, { seriesId: c._id });
    expect((await ver(id)).body.itens.map(i => i.obra.title)).toEqual(['A', 'C']);
    expect(String(b._id)).toBeTruthy();
  });

  it('coleção com item de obra que nunca existiu (dado velho) abre sem erro', async () => {
    const id = await colecaoPronta();
    await Colecao.updateOne({ _id: id }, { $push: { items: { tipo: 'capitulo', seriesId: '64b0000000000000000000aa', episodeId: '64b0000000000000000000bb' } } });
    const r = await ver(id);
    expect(r.status).toBe(200);
    expect(r.body.itens).toEqual([]);
  });
});

describe('moderação pelo administrador', () => {
  it('só admin acessa; lista com busca e 20 por página', async () => {
    await Colecao.insertMany(Array.from({ length: 25 }, (_, i) => ({ ownerId: auth.getId('user'), title: `Coleção ${i}` })));
    await Colecao.create({ ownerId: idOutro, title: 'Especial xyz' });
    expect((await request(app).get('/api/admin/colecoes').set(dono())).status).toBe(403);
    expect((await request(app).get('/api/admin/colecoes')).status).toBe(401);
    const p1 = await request(app).get('/api/admin/colecoes').set(admin());
    expect(p1.body.itens).toHaveLength(20);
    expect(p1.body.temMais).toBe(true);
    const p2 = await request(app).get('/api/admin/colecoes?pagina=2').set(admin());
    expect(p2.body.itens).toHaveLength(6);
    expect(p2.body.temMais).toBe(false);
    const busca = await request(app).get('/api/admin/colecoes?q=XYZ').set(admin());
    expect(busca.body.itens.map(c => [c.title, c.criador])).toEqual([['Especial xyz', 'Outra Pessoa']]);
    expect((await request(app).get('/api/admin/colecoes?q=.*').set(admin())).body.itens).toEqual([]);
  });

  it('tira a capa imprópria (apaga do Bunny, registra no log) e a coleção continua', async () => {
    const id = (await request(app).post('/api/colecoes').set(dono()).field('title', 'Capa ruim')
      .attach('capa', await png(), { filename: 'c.png', contentType: 'image/png' })).body._id;
    const caminho = subidos[0].caminho;
    expect((await request(app).delete(`/api/admin/colecoes/${id}/capa`).set(dono())).status).toBe(403);
    const r = await request(app).delete(`/api/admin/colecoes/${id}/capa`).set(admin());
    expect(r.status).toBe(200);
    expect(r.body.cover_image).toBe('');
    expect(apagados).toEqual([caminho]);
    expect((await ver(id)).body).toMatchObject({ title: 'Capa ruim', cover_image: '' });
    const log = await AdminLog.findOne({ action: 'COLECAO_REMOVER_CAPA' }).lean();
    expect(log).toMatchObject({ targetId: id, adminId: auth.getId('admin') });
  });

  it('apaga a coleção inteira (e a capa), com registro; id ruim é 404', async () => {
    const id = (await request(app).post('/api/colecoes').set(dono()).field('title', 'Imprópria')
      .attach('capa', await png(), { filename: 'c.png', contentType: 'image/png' })).body._id;
    expect((await request(app).delete(`/api/admin/colecoes/${id}`).set(outro())).status).toBe(403);
    expect((await request(app).delete(`/api/admin/colecoes/${id}`).set(admin())).status).toBe(200);
    expect(await Colecao.countDocuments()).toBe(0);
    expect(apagados).toHaveLength(1);
    expect((await ver(id)).status).toBe(404);
    expect(await AdminLog.countDocuments({ action: 'COLECAO_REMOVER', targetId: id })).toBe(1);
    expect((await request(app).delete(`/api/admin/colecoes/${id}`).set(admin())).status).toBe(404);
    expect((await request(app).delete('/api/admin/colecoes/lixo').set(admin())).status).toBe(404);
  });
});

describe('LGPD: as coleções são dado do titular', () => {
  it('a exportação traz as coleções do titular, só as dele', async () => {
    const a = await obra();
    const id = await colecaoPronta({ description: 'Minha lista' });
    await addObra(id, a);
    await criar({ title: 'Da outra pessoa' }, outro());
    const r = await request(app).get('/api/account/me/export').set(dono());
    expect(r.status).toBe(200);
    expect(r.body.colecoes).toHaveLength(1);
    expect(r.body.colecoes[0]).toMatchObject({ title: 'Minhas favoritas', description: 'Minha lista' });
    expect(r.body.colecoes[0].items).toEqual([{ tipo: 'obra', seriesId: String(a._id), episodeId: null }]);
  });

  it('excluir a conta apaga as coleções (e as capas); as dos outros ficam', async () => {
    const reg = await request(app).post('/api/auth/register').send({ email: 'sairei@lorflux.test', password: 'Sairei@12345', nome: 'Vou Sair', acceptedTerms: true });
    const h = { Authorization: `Bearer ${reg.body.accessToken}` };
    await request(app).post('/api/colecoes').set(h).field('title', 'Some junto')
      .attach('capa', await png(), { filename: 'c.png', contentType: 'image/png' });
    const caminho = subidos[0].caminho;
    await colecaoPronta({ title: 'Fica' });
    const r = await request(app).delete('/api/account/me').set(h).send({ password: 'Sairei@12345' });
    expect(r.status).toBe(200);
    expect((await Colecao.find().lean()).map(c => c.title)).toEqual(['Fica']);
    expect(apagados).toEqual([caminho]);
  });
});
