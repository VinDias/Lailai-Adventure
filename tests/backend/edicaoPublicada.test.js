/**
 * Fase 8, item 1: edição pelo autor de obra NO AR e de capítulo NO AR de obra
 * de vídeo, com aprovação (services/edicaoPublicadaService.js,
 * models/EdicaoPublicada.js, rotas /api/portal/edicoes, o desvio em
 * services/midiaPorIdiomaService.js e a fila em routes/adminPortal.js).
 *
 * Escopo (docs/proposta-99-804486-2026-12-11.txt): "capa da obra, capa e
 * legenda por idioma do episódio, título e sinopse. Em obra publicada a
 * mudança passa pela Fila de Aprovação antes de ir ao ar". Combinado com o
 * cliente em 11/12/2026: a versão antiga fica no ar até o admin aprovar.
 *
 * O QUE ESTE ARQUIVO GARANTE:
 * - o que o autor muda numa obra ou capítulo no ar NÃO aparece para o leitor
 *   (rota pública e banco iguais) até a aprovação;
 * - enviar põe na fila com o antes e o depois; em análise ninguém mexe (403);
 * - aprovar troca tudo de uma vez, só os campos mudados, por cima do que está
 *   no ar na hora; a tradução da sinopse entra por idioma e o gênero traduzido
 *   fica; capas e legendas por idioma que saíram vão embora do Bunny; a capa
 *   principal antiga fica; sem aviso de capítulo novo nem recálculo (R7);
 * - devolver guarda o motivo, manda para a conversa do canal e nada muda;
 * - descartar e excluir a obra ou o capítulo apagam só os arquivos da edição;
 * - outro autor 404; capítulo de quadrinhos no ar continua como antes (403).
 *
 * Bunny falso (envio e apagar guardam o que receberam). O QUE NÃO GARANTE: a
 * tela (tests/frontend/edicaoPublicada.test.tsx) nem o Bunny de verdade.
 */
const request = require('supertest');
const bcrypt = require('bcrypt');
const sharp = require('sharp');
const db = require('../helpers/db');
const auth = require('../helpers/auth');

let app, Episode, Series, Channel, User, EdicaoPublicada, MensagemPortal, AdminLog, bunny, translationService;
let notificationService, recommendationService, servico;

const CDN = 'cdn-edicao-publicada-teste.b-cdn.net';
const url = (c) => `https://${CDN}/${c}`;
const caminho = (u) => u.replace(`https://${CDN}/`, '');
let noBunny;
let apagados;

const ambiente = {};
beforeAll(async () => {
  for (const k of ['BUNNY_STORAGE_ZONE', 'BUNNY_STORAGE_KEY', 'BUNNY_STORAGE_HOSTNAME']) ambiente[k] = process.env[k];
  process.env.BUNNY_STORAGE_ZONE = 'zona-edicao-teste';
  process.env.BUNNY_STORAGE_KEY = 'chave-edicao-teste';
  process.env.BUNNY_STORAGE_HOSTNAME = CDN;
  await db.connect();
  app = require('../../server');
  Episode = require('../../models/Episode');
  Series = require('../../models/Series');
  Channel = require('../../models/Channel');
  User = require('../../models/User');
  EdicaoPublicada = require('../../models/EdicaoPublicada');
  MensagemPortal = require('../../models/MensagemPortal');
  AdminLog = require('../../models/AdminLog');
  bunny = require('../../utils/bunnyStorage');
  translationService = require('../../services/translationService');
  notificationService = require('../../services/notificationService');
  recommendationService = require('../../services/recommendationService');
  servico = require('../../services/edicaoPublicadaService');
  await auth.createUsers(app);
});
afterAll(async () => {
  for (const [k, v] of Object.entries(ambiente)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  bunny.__setUploaderForTests(null);
  bunny.__setDeleterForTests(null);
  translationService.__setTranslatorForTests(null);
  await db.closeDatabase();
});
beforeEach(() => {
  noBunny = new Map();
  apagados = [];
  bunny.__setUploaderForTests(async (buffer, c) => { noBunny.set(c, buffer); return url(c); });
  bunny.__setDeleterForTests(async (c) => { apagados.push(c); noBunny.delete(c); });
});
afterEach(() => {
  translationService.__setTranslatorForTests(null);
  vi.restoreAllMocks();
});

const tradutor = async (texto, l) => `${l.toUpperCase()}:${texto}`;
const SRT = Buffer.from('1\n00:00:01,000 --> 00:00:03,500\nOlá\n', 'utf8');
let jpegCache, pngCache;
const jpeg = async () => (jpegCache ||= await sharp({ create: { width: 400, height: 640, channels: 3, background: '#335577' } }).jpeg().toBuffer());
const png = async () => (pngCache ||= await sharp({ create: { width: 400, height: 640, channels: 4, background: { r: 9, g: 9, b: 9, alpha: 1 } } }).png().toBuffer());

let contador = 0;
async function criarAutor() {
  contador += 1;
  const email = `edicao-${contador}-${Date.now()}@lorflux.test`;
  const user = await User.create({ email, passwordHash: await bcrypt.hash('Senha@123', 4), nome: `Autor ${contador}`, role: 'user' });
  const login = await request(app).post('/api/auth/login').send({ email, password: 'Senha@123' });
  const canal = await Channel.create({ ownerId: user._id, name: `Canal Edicao ${contador} ${Date.now()}` });
  return { token: login.body.accessToken, canal, user };
}
async function criarObra(autor, { publicada = true, tipo = 'vcine', extra = {} } = {}) {
  contador += 1;
  return Series.create({
    title: `Obra Edicao ${contador}`, description: 'Sinopse antiga', content_type: tipo, channelId: autor.canal._id,
    isPublished: publicada, genre: 'Drama', content_rating: 'teen', ...extra,
  });
}
async function criarCapitulo(series, { status = 'published', extra = {} } = {}) {
  return Episode.create({ seriesId: series._id, episode_number: 3, title: 'Capítulo três', description: 'Sinopse do capítulo', status, ...extra });
}

const com = (req, token) => (token ? req.set('Authorization', `Bearer ${token}`) : req);
const admin = () => auth.getToken('admin');
const P = '/api/portal';
const M = '/api/midia-idioma';
const salvarTexto = (alvo, doc, token, body) => com(request(app).put(`${P}/edicoes/${alvo}/${doc._id}`), token).send(body);
const subirCapa = (alvo, doc, token, buf, nome = 'capa.jpg') => com(request(app).put(`${P}/edicoes/${alvo}/${doc._id}/capa`), token).attach('arquivo', buf, nome);
const enviar = (alvo, doc, token) => com(request(app).post(`${P}/edicoes/${alvo}/${doc._id}/enviar`), token).send({});
const descartar = (alvo, doc, token) => com(request(app).delete(`${P}/edicoes/${alvo}/${doc._id}`), token).send({});
const aprovar = (doc) => com(request(app).post(`/api/admin/aprovacoes/edicoes/${doc._id}/aprovar`), admin()).send({});
const devolver = (doc, texto) => com(request(app).post(`/api/admin/aprovacoes/edicao/${doc._id}/devolver`), admin()).send({ texto });
const fila = async () => (await com(request(app).get('/api/admin/aprovacoes'), admin())).body.itens;
const obraNoBanco = (s) => Series.findById(s._id).lean();
const capNoBanco = (e) => Episode.findById(e._id).lean();

describe('obra no ar: título e sinopse', () => {
  it('o autor muda: o leitor continua vendo a versão do ar até a aprovação', async () => {
    const autor = await criarAutor();
    const obra = await criarObra(autor);
    translationService.__setTranslatorForTests(tradutor);
    const r = await salvarTexto('obras', obra, autor.token, { title: 'Título novo', description: 'Sinopse nova' });
    expect(r.status).toBe(200);
    expect(r.body.edicao).toMatchObject({ alvo: 'obra', status: 'editando', total: 2, mudancas: { title: 'Título novo', description: 'Sinopse nova' } });

    const noAr = await obraNoBanco(obra);
    expect(noAr.title).toBe(obra.title);
    expect(noAr.description).toBe('Sinopse antiga');
    const publico = await request(app).get(`/api/content/series/${obra._id}`);
    expect(publico.status).toBe(200);
    expect(JSON.stringify(publico.body)).not.toContain('Título novo');
    expect(JSON.stringify(publico.body)).toContain(obra.title);
  });

  it('enviar põe na fila com o antes e o depois; em análise o autor não mexe em nada (403)', async () => {
    const autor = await criarAutor();
    const obra = await criarObra(autor);
    await salvarTexto('obras', obra, autor.token, { title: 'Título da fila' });
    const e = await enviar('obras', obra, autor.token);
    expect(e.status).toBe(200);
    expect(e.body.edicao.status).toBe('enviada');

    const item = (await fila()).find(i => i.tipo === 'edicao' && String(i.id) === String(obra._id));
    expect(item).toMatchObject({ alvo: 'obra', title: obra.title, serie: { title: obra.title } });
    expect(item.mudancas).toEqual([{ campo: 'title', antes: obra.title, depois: 'Título da fila' }]);

    expect((await salvarTexto('obras', obra, autor.token, { title: 'Outro' })).status).toBe(403);
    expect((await subirCapa('obras', obra, autor.token, await jpeg())).status).toBe(403);
    const porIdioma = await com(request(app).put(`${M}/obras/${obra._id}/capa/en`), autor.token).attach('arquivo', await jpeg(), 'c.jpg');
    expect(porIdioma.status).toBe(403);
    expect((await descartar('obras', obra, autor.token)).status).toBe(403);
    expect(noBunny.size).toBe(0);
    expect((await EdicaoPublicada.findById(obra._id).lean()).title).toBe('Título da fila');
  });

  it('aprovar: vai ao ar, a sinopse traduzida entra por idioma e o gênero traduzido fica; sem aviso de capítulo novo; AdminLog', async () => {
    const autor = await criarAutor();
    const obra = await criarObra(autor, { extra: { translations: { en: { genre: 'EN-genero', description: 'EN:Sinopse antiga' } } } });
    translationService.__setTranslatorForTests(tradutor);
    await salvarTexto('obras', obra, autor.token, { title: 'Título aprovado', description: 'Sinopse aprovada' });
    await enviar('obras', obra, autor.token);
    const push = vi.spyOn(notificationService, 'notifyEpisodePublished');
    const recalculo = vi.spyOn(recommendationService, 'dispararRecalculo');

    const r = await aprovar(obra);
    expect(r.status).toBe(200);
    const doc = await obraNoBanco(obra);
    expect(doc.title).toBe('Título aprovado');
    expect(doc.description).toBe('Sinopse aprovada');
    expect(doc.translations.en).toEqual({ genre: 'EN-genero', description: 'EN:Sinopse aprovada' });
    expect(doc.translations.es.description).toBe('ES:Sinopse aprovada');
    expect(doc.translations.zh.description).toBe('ZH:Sinopse aprovada');
    expect(await EdicaoPublicada.findById(obra._id)).toBeNull();
    expect(push).not.toHaveBeenCalled();
    expect(recalculo).not.toHaveBeenCalled();
    const log = await AdminLog.findOne({ action: 'APROVAR_EDICAO_PUBLICADA', targetId: String(obra._id) }).lean();
    expect(log.details).toMatchObject({ alvo: 'obra', title: 'Título aprovado', campos: ['title', 'description'] });
    expect((await fila()).some(i => String(i.id) === String(obra._id))).toBe(false);
  });

  it('sem tradução disponível, a tradução velha da sinopse sai na aprovação (quem lê em outro idioma vê a original)', async () => {
    const autor = await criarAutor();
    const obra = await criarObra(autor, { extra: { translations: { en: { genre: 'EN-genero', description: 'EN:Sinopse antiga' } } } });
    await salvarTexto('obras', obra, autor.token, { description: 'Sinopse sem tradução' });
    await enviar('obras', obra, autor.token);
    expect((await aprovar(obra)).status).toBe(200);
    const doc = await obraNoBanco(obra);
    expect(doc.description).toBe('Sinopse sem tradução');
    expect(doc.translations.en.genre).toBe('EN-genero');
    expect(doc.translations.en.description).toBeUndefined();
  });

  it('devolver: motivo para o autor e na conversa do canal, nada muda no ar; o autor corrige e reenvia', async () => {
    const autor = await criarAutor();
    const obra = await criarObra(autor);
    await salvarTexto('obras', obra, autor.token, { title: 'Título com erro' });
    await enviar('obras', obra, autor.token);

    const d = await devolver(obra, 'O título tem um erro de digitação.');
    expect(d.status).toBe(200);
    expect(d.body.edicao).toMatchObject({ status: 'editando', devolucao: { motivo: 'O título tem um erro de digitação.' } });
    const msg = await MensagemPortal.findOne({ refId: obra._id }).lean();
    expect(msg).toMatchObject({ autorTipo: 'editor', refTipo: 'series', texto: 'O título tem um erro de digitação.' });
    expect(String(msg.canalId)).toBe(String(autor.canal._id));
    expect((await obraNoBanco(obra)).title).toBe(obra.title);
    expect(await AdminLog.exists({ action: 'DEVOLVER_EDICAO_PUBLICADA', targetId: String(obra._id) })).toBeTruthy();

    const lista = await com(request(app).get(`${P}/series/${obra._id}/edicoes`), autor.token);
    expect(lista.body.edicoes[0].devolucao.motivo).toBe('O título tem um erro de digitação.');
    expect((await salvarTexto('obras', obra, autor.token, { title: 'Título certo' })).status).toBe(200);
    expect((await enviar('obras', obra, autor.token)).status).toBe(200);
    expect((await aprovar(obra)).status).toBe(200);
    expect((await obraNoBanco(obra)).title).toBe('Título certo');
  });

  it('valor igual ao do ar desfaz a mudança; sem mudança não envia; título vazio é 400', async () => {
    const autor = await criarAutor();
    const obra = await criarObra(autor);
    await salvarTexto('obras', obra, autor.token, { title: 'Mudou' });
    const volta = await salvarTexto('obras', obra, autor.token, { title: `  ${obra.title} ` });
    expect(volta.status).toBe(200);
    expect(volta.body.edicao.total).toBe(0);
    expect((await enviar('obras', obra, autor.token)).status).toBe(400);
    expect((await salvarTexto('obras', obra, autor.token, { title: '   ' })).status).toBe(400);
    expect((await salvarTexto('obras', obra, autor.token, {})).status).toBe(400);
  });

  it('outro autor 404, sem login 401, obra em rascunho 400 (edita direto, como antes)', async () => {
    const dono = await criarAutor();
    const outro = await criarAutor();
    const obra = await criarObra(dono);
    const rascunho = await criarObra(dono, { publicada: false });
    expect((await salvarTexto('obras', obra, outro.token, { title: 'Invasor' })).status).toBe(404);
    expect((await com(request(app).get(`${P}/series/${obra._id}/edicoes`), outro.token)).status).toBe(404);
    expect((await salvarTexto('obras', obra, null, { title: 'X' })).status).toBe(401);
    expect((await salvarTexto('obras', rascunho, dono.token, { title: 'X' })).status).toBe(400);
    expect((await salvarTexto('obras', { _id: 'abc' }, dono.token, { title: 'X' })).status).toBe(404);
    expect(await EdicaoPublicada.countDocuments({ _id: { $in: [obra._id, rascunho._id] } })).toBe(0);
  });

  it('a obra saiu do ar antes da aprovação: 409, nada muda e a edição continua na fila', async () => {
    const autor = await criarAutor();
    const obra = await criarObra(autor);
    await salvarTexto('obras', obra, autor.token, { title: 'Não vai' });
    await enviar('obras', obra, autor.token);
    await Series.updateOne({ _id: obra._id }, { $set: { isPublished: false } });
    expect((await aprovar(obra)).status).toBe(409);
    expect((await obraNoBanco(obra)).title).toBe(obra.title);
    expect((await EdicaoPublicada.findById(obra._id).lean()).status).toBe('enviada');
    // O autor ainda pode desistir de uma edição presa.
    await devolver(obra, 'Obra fora do ar.');
    expect((await descartar('obras', obra, autor.token)).body.descartada).toBe(true);
  });
});

describe('capa principal da obra no ar', () => {
  it('a capa nova fica na edição; trocar de novo apaga a anterior; aprovar põe no ar e a capa antiga fica no Bunny', async () => {
    const autor = await criarAutor();
    const original = url('lorflux/series/obra/covers/original.jpg');
    const obra = await criarObra(autor, { extra: { cover_image: original } });
    const r1 = await subirCapa('obras', obra, autor.token, await jpeg());
    expect(r1.status).toBe(200);
    const primeira = r1.body.edicao.mudancas.capa;
    expect(primeira).toMatch(/\/capas\/capa-.*\.jpg$/);
    expect((await obraNoBanco(obra)).cover_image).toBe(original);

    const r2 = await subirCapa('obras', obra, autor.token, await png(), 'nova.png');
    const segunda = r2.body.edicao.mudancas.capa;
    expect(segunda).toMatch(/\.png$/);
    expect(apagados).toEqual([caminho(primeira)]);

    await enviar('obras', obra, autor.token);
    const item = (await fila()).find(i => String(i.id) === String(obra._id));
    expect(item.mudancas).toEqual([{ campo: 'capa', antes: original, depois: segunda }]);
    expect((await aprovar(obra)).status).toBe(200);
    expect((await obraNoBanco(obra)).cover_image).toBe(segunda);
    expect(apagados).toEqual([caminho(primeira)]);
  });

  it('desfazer a capa nova apaga o arquivo; arquivo que não é imagem é 400 e nada sobe', async () => {
    const autor = await criarAutor();
    const obra = await criarObra(autor);
    const r = await subirCapa('obras', obra, autor.token, await jpeg());
    const nova = r.body.edicao.mudancas.capa;
    const d = await com(request(app).delete(`${P}/edicoes/obras/${obra._id}/capa`), autor.token);
    expect(d.status).toBe(200);
    expect(d.body.edicao.mudancas.capa).toBeUndefined();
    expect(apagados).toEqual([caminho(nova)]);
    expect((await com(request(app).delete(`${P}/edicoes/obras/${obra._id}/capa`), autor.token)).status).toBe(404);
    expect((await subirCapa('obras', obra, autor.token, Buffer.from('<svg></svg>'))).status).toBe(400);
    expect(noBunny.size).toBe(0);
  });

  it('descartar apaga do Bunny só os arquivos da edição; o que está no ar fica', async () => {
    const autor = await criarAutor();
    const capaEnNoAr = url('lorflux/series/obra/capas/capa-en-no-ar.jpg');
    const obra = await criarObra(autor, { extra: { coverByLang: { en: capaEnNoAr } } });
    const c = await subirCapa('obras', obra, autor.token, await jpeg());
    const porIdioma = await com(request(app).put(`${M}/obras/${obra._id}/capa/es`), autor.token).attach('arquivo', await jpeg(), 'c.jpg');
    expect(porIdioma.status).toBe(200);
    await com(request(app).delete(`${M}/obras/${obra._id}/capa/en`), autor.token);
    const d = await descartar('obras', obra, autor.token);
    expect(d.status).toBe(200);
    expect(d.body).toMatchObject({ descartada: true, apagadosDoBunny: 2 });
    expect(apagados.sort()).toEqual([caminho(c.body.edicao.mudancas.capa), caminho(porIdioma.body.edicao.mudancas.capas.es)].sort());
    expect(await EdicaoPublicada.findById(obra._id)).toBeNull();
    const doc = await obraNoBanco(obra);
    expect(doc.coverByLang.en).toBe(capaEnNoAr);
    expect(doc.coverByLang.es).toBe('');
  });
});

describe('capas por idioma da obra no ar (rotas de sempre, /api/midia-idioma)', () => {
  it('o dono troca a capa de um idioma: vai para a edição, o ar não muda; aprovar troca e apaga a antiga', async () => {
    const autor = await criarAutor();
    const velha = url('lorflux/series/obra/capas/capa-en-velha.jpg');
    const obra = await criarObra(autor, { extra: { coverByLang: { en: velha } } });
    const r = await com(request(app).put(`${M}/obras/${obra._id}/capa/en`), autor.token).attach('arquivo', await jpeg(), 'c.jpg');
    expect(r.status).toBe(200);
    expect(r.body.coverByLang).toBeUndefined();
    const nova = r.body.edicao.mudancas.capas.en;
    expect(nova).toMatch(/capa-en-.*\.jpg$/);
    expect((await obraNoBanco(obra)).coverByLang.en).toBe(velha);

    await enviar('obras', obra, autor.token);
    const item = (await fila()).find(i => String(i.id) === String(obra._id));
    expect(item.mudancas).toEqual([{ campo: 'capaIdioma', idioma: 'en', antes: velha, depois: nova }]);
    expect((await aprovar(obra)).status).toBe(200);
    expect((await obraNoBanco(obra)).coverByLang.en).toBe(nova);
    expect(apagados).toEqual([caminho(velha)]);
  });

  it('remover o que está no ar marca a remoção; remover de novo desfaz; nada no ar nem pendente é 404', async () => {
    const autor = await criarAutor();
    const capaEs = url('lorflux/series/obra/capas/capa-es.jpg');
    const obra = await criarObra(autor, { extra: { coverByLang: { es: capaEs } } });
    const del = (l) => com(request(app).delete(`${M}/obras/${obra._id}/capa/${l}`), autor.token);

    const marca = await del('es');
    expect(marca.status).toBe(200);
    expect(marca.body.edicao.mudancas.capas.es).toBe('');
    expect((await obraNoBanco(obra)).coverByLang.es).toBe(capaEs);
    const desfaz = await del('es');
    expect(desfaz.body).toMatchObject({ desfeito: true });
    expect(desfaz.body.edicao.mudancas.capas.es).toBeUndefined();
    expect((await del('zh')).status).toBe(404);

    // Capa nova pendente: remover desfaz e o arquivo da edição sai do Bunny.
    const sobe = await com(request(app).put(`${M}/obras/${obra._id}/capa/pt`), autor.token).attach('arquivo', await jpeg(), 'c.jpg');
    const pendente = sobe.body.edicao.mudancas.capas.pt;
    expect((await del('pt')).body.desfeito).toBe(true);
    expect(apagados).toEqual([caminho(pendente)]);
    expect(apagados).not.toContain(caminho(capaEs));

    // A remoção aprovada apaga o arquivo do ar.
    await del('es');
    await enviar('obras', obra, autor.token);
    expect((await aprovar(obra)).status).toBe(200);
    expect((await obraNoBanco(obra)).coverByLang.es).toBe('');
    expect(apagados).toContain(caminho(capaEs));
  });
});

describe('capítulo no ar de obra de vídeo', () => {
  it('título, sinopse, capa, capa e legenda por idioma ficam pendentes; aprovar troca tudo de uma vez', async () => {
    const autor = await criarAutor();
    const obra = await criarObra(autor, { tipo: 'hqcine' });
    const legPt = url('lorflux/series/obra/ep-03/x/legenda-pt.vtt');
    const legEn = url('lorflux/series/obra/ep-03/x/legenda-en.vtt');
    const capaEn = url('lorflux/series/obra/ep-03/x/capa-en.jpg');
    const thumb = url('lorflux/series/obra/ep-03/x/capa.jpg');
    const ep = await criarCapitulo(obra, {
      extra: {
        thumbnail: thumb,
        thumbnailByLang: { en: capaEn },
        subtitles: [{ language: 'pt', url: legPt, bytes: 10 }, { language: 'en', url: legEn, bytes: 10 }],
      },
    });
    const t = await salvarTexto('episodios', ep, autor.token, { title: 'Capítulo três (revisto)', description: 'Sinopse revista' });
    expect(t.status).toBe(200);
    const capa = await subirCapa('episodios', ep, autor.token, await jpeg());
    expect(capa.status).toBe(200);
    const pt = await com(request(app).put(`${M}/episodios/${ep._id}/legendas/pt`), autor.token).attach('arquivo', SRT, 'pt.srt');
    expect(pt.status).toBe(200);
    expect(pt.body.subtitles).toBeUndefined();
    const es = await com(request(app).put(`${M}/episodios/${ep._id}/legendas/es`), autor.token).attach('arquivo', SRT, 'es.srt');
    expect((await com(request(app).delete(`${M}/episodios/${ep._id}/legendas/en`), autor.token)).status).toBe(200);
    const capaEnNova = await com(request(app).put(`${M}/episodios/${ep._id}/capa/en`), autor.token).attach('arquivo', await png(), 'c.png');
    expect(capaEnNova.status).toBe(200);

    const antes = await capNoBanco(ep);
    expect(antes.title).toBe('Capítulo três');
    expect(antes.thumbnail).toBe(thumb);
    expect(antes.subtitles.map(s => s.url)).toEqual([legPt, legEn]);
    expect(antes.thumbnailByLang.en).toBe(capaEn);
    const publico = await request(app).get(`/api/content/series/${obra._id}/episodes`);
    expect(JSON.stringify(publico.body)).not.toContain('revisto');

    expect((await enviar('episodios', ep, autor.token)).status).toBe(200);
    const item = (await fila()).find(i => String(i.id) === String(ep._id));
    expect(item).toMatchObject({ alvo: 'episodio', content_type: 'hqcine', episode_number: 3 });
    expect(item.mudancas.map(m => m.campo + (m.idioma ? `-${m.idioma}` : ''))).toEqual(
      ['title', 'description', 'capa', 'capaIdioma-en', 'legenda-pt', 'legenda-en', 'legenda-es']);
    expect(item.mudancas.find(m => m.campo === 'legenda' && m.idioma === 'en')).toMatchObject({ antes: legEn, depois: null });

    expect((await aprovar(ep)).status).toBe(200);
    const depois = await capNoBanco(ep);
    expect(depois.title).toBe('Capítulo três (revisto)');
    expect(depois.description).toBe('Sinopse revista');
    expect(depois.thumbnail).toBe(capa.body.edicao.mudancas.capa);
    expect(depois.thumbnailByLang.en).toBe(capaEnNova.body.edicao.mudancas.capas.en);
    expect(depois.subtitles.map(s => s.language)).toEqual(['pt', 'es']);
    expect(depois.subtitles[0].url).toBe(pt.body.edicao.mudancas.legendas.pt.url);
    expect(depois.subtitles[1].url).toBe(es.body.edicao.mudancas.legendas.es.url);
    expect(depois.status).toBe('published');
    expect(apagados.sort()).toEqual([caminho(legPt), caminho(legEn), caminho(capaEn)].sort());
  });

  it('o admin mexeu direto nas legendas depois do envio: a aprovação aplica por cima do que está no ar', async () => {
    const autor = await criarAutor();
    const obra = await criarObra(autor);
    const ep = await criarCapitulo(obra);
    await com(request(app).put(`${M}/episodios/${ep._id}/legendas/es`), autor.token).attach('arquivo', SRT, 'es.srt');
    await enviar('episodios', ep, autor.token);
    const adm = await com(request(app).put(`${M}/episodios/${ep._id}/legendas/zh`), admin()).attach('arquivo', SRT, 'zh.srt');
    expect(adm.status).toBe(200);
    expect((await aprovar(ep)).status).toBe(200);
    expect((await capNoBanco(ep)).subtitles.map(s => s.language)).toEqual(['zh', 'es']);
  });

  it('capítulo de quadrinhos no ar: o autor continua sem trocar legenda ou capa por idioma (403) e a edição com aprovação não vale', async () => {
    const autor = await criarAutor();
    const obra = await criarObra(autor, { tipo: 'hiqua' });
    const ep = await criarCapitulo(obra);
    const capa = await com(request(app).put(`${M}/episodios/${ep._id}/capa/en`), autor.token).attach('arquivo', await jpeg(), 'c.jpg');
    expect(capa.status).toBe(403);
    expect((await salvarTexto('episodios', ep, autor.token, { title: 'X' })).status).toBe(400);
    expect(noBunny.size).toBe(0);
  });

  it('capítulo em rascunho de obra no ar: nada muda, grava direto como antes', async () => {
    const autor = await criarAutor();
    const obra = await criarObra(autor);
    const ep = await criarCapitulo(obra, { status: 'draft' });
    const r = await com(request(app).put(`${M}/episodios/${ep._id}/legendas/en`), autor.token).attach('arquivo', SRT, 'en.srt');
    expect(r.status).toBe(200);
    expect(r.body.subtitles).toHaveLength(1);
    expect(await EdicaoPublicada.findById(ep._id)).toBeNull();
    expect((await salvarTexto('episodios', ep, autor.token, { title: 'X' })).status).toBe(400);
  });
});

describe('exclusão e Meu Estúdio', () => {
  it('o autor exclui a obra com edições pendentes: elas somem e os arquivos delas saem do Bunny', async () => {
    const autor = await criarAutor();
    const obra = await criarObra(autor);
    const ep = await criarCapitulo(obra);
    const c = await subirCapa('obras', obra, autor.token, await jpeg());
    const leg = await com(request(app).put(`${M}/episodios/${ep._id}/legendas/en`), autor.token).attach('arquivo', SRT, 'en.srt');
    expect(await EdicaoPublicada.countDocuments({ seriesId: obra._id })).toBe(2);
    const del = await com(request(app).delete(`${P}/series/${obra._id}`), autor.token).send({ confirmacao: obra.title });
    expect(del.status).toBe(200);
    expect(await EdicaoPublicada.countDocuments({ seriesId: obra._id })).toBe(0);
    expect(apagados).toEqual(expect.arrayContaining([caminho(c.body.edicao.mudancas.capa), caminho(leg.body.edicao.mudancas.legendas.en.url)]));
  });

  it('o admin exclui o capítulo com edição pendente: ela some', async () => {
    const autor = await criarAutor();
    const obra = await criarObra(autor);
    const ep = await criarCapitulo(obra);
    const leg = await com(request(app).put(`${M}/episodios/${ep._id}/legendas/en`), autor.token).attach('arquivo', SRT, 'en.srt');
    const del = await com(request(app).delete(`/api/content/episodes/${ep._id}`), admin());
    expect(del.status).toBe(200);
    expect(await EdicaoPublicada.findById(ep._id)).toBeNull();
    expect(apagados).toContain(caminho(leg.body.edicao.mudancas.legendas.en.url));
  });

  it('a edição enviada conta nos pendentes do Meu Estúdio', async () => {
    const autor = await criarAutor();
    const obra = await criarObra(autor);
    const pendentes = async () => (await com(request(app).get(`${P}/meu-estudio`), autor.token)).body.canais[0].pendentes;
    expect(await pendentes()).toBe(0);
    await salvarTexto('obras', obra, autor.token, { title: 'Na fila' });
    expect(await pendentes()).toBe(0);
    await enviar('obras', obra, autor.token);
    expect(await pendentes()).toBe(1);
  });
});

describe('legendasDepois e travaDasLegendas', () => {
  it('mantém a ordem do ar, troca no lugar, tira a removida e põe a nova no fim, sem repetir idioma', () => {
    const noAr = [{ language: 'en', url: 'a' }, { language: 'pt', url: 'b' }, { language: 'en', url: 'c' }];
    const lista = servico.legendasDepois(noAr, { pt: { url: 'b2', bytes: 1 }, en: { remover: true }, zh: { url: 'z', bytes: 2 } });
    expect(lista).toEqual([{ language: 'pt', url: 'b2', bytes: 1 }, { language: 'zh', url: 'z', bytes: 2 }]);
  });

  it('a trava casa só a lista lida (tamanho e idioma com URL); sem legenda, casa lista vazia ou ausente', () => {
    expect(servico.travaDasLegendas([])).toEqual({ $or: [{ subtitles: { $exists: false } }, { subtitles: { $size: 0 } }] });
    expect(servico.travaDasLegendas([{ language: 'pt', url: 'u' }])).toEqual({
      subtitles: { $size: 1, $all: [{ $elemMatch: { language: 'pt', url: 'u' } }] },
    });
  });
});

// Achados da revisão de 12/12/2026: nada fica preso no meio da aprovação, a
// tradução não roda à toa e o capítulo movido de obra leva a edição junto.
describe('aprovação que falha no meio, tradução e capítulo movido', () => {
  const vencida = () => new Date(Date.now() - servico.TRAVA_VENCE_MS - 1000);

  it('trava de aprovação: recente some da fila e não se aprova de novo; vencida volta para a fila e se aprova ou devolve', async () => {
    const autor = await criarAutor();
    const obra = await criarObra(autor);
    await salvarTexto('obras', obra, autor.token, { title: 'Presa na aprovação' });
    await enviar('obras', obra, autor.token);
    // O processo caiu depois de pôr a trava e antes de aplicar.
    await EdicaoPublicada.updateOne({ _id: obra._id }, { $set: { status: 'aprovando', aprovandoEm: new Date() } });
    expect((await fila()).some(i => String(i.id) === String(obra._id))).toBe(false);
    expect((await aprovar(obra)).status).toBe(400);
    expect((await salvarTexto('obras', obra, autor.token, { title: 'Outro' })).status).toBe(403);

    await EdicaoPublicada.updateOne({ _id: obra._id }, { $set: { aprovandoEm: vencida() } });
    expect((await fila()).some(i => String(i.id) === String(obra._id))).toBe(true);
    expect((await aprovar(obra)).status).toBe(200);
    expect((await obraNoBanco(obra)).title).toBe('Presa na aprovação');
    expect(await EdicaoPublicada.findById(obra._id)).toBeNull();

    // Trava sem data também vence; devolver tira a trava.
    const outra = await criarObra(autor);
    await salvarTexto('obras', outra, autor.token, { title: 'Vai voltar' });
    await enviar('obras', outra, autor.token);
    await EdicaoPublicada.updateOne({ _id: outra._id }, { $set: { status: 'aprovando' } });
    expect((await devolver(outra, 'Faltou a sinopse.')).status).toBe(200);
    const ed = await EdicaoPublicada.findById(outra._id).lean();
    expect(ed.status).toBe('editando');
    expect(ed.aprovandoEm).toBeUndefined();
  });

  it('foi ao ar mas apagar a edição falhou: responde ok, não volta para "enviada" e a trava vence sozinha (aprovar de novo dá no mesmo)', async () => {
    const autor = await criarAutor();
    const obra = await criarObra(autor);
    await salvarTexto('obras', obra, autor.token, { title: 'Já no ar' });
    await enviar('obras', obra, autor.token);
    const apagar = vi.spyOn(EdicaoPublicada, 'deleteOne').mockRejectedValueOnce(new Error('banco caiu'));
    expect((await aprovar(obra)).status).toBe(200);
    expect(apagar).toHaveBeenCalledWith({ _id: String(obra._id), status: 'aprovando' });
    expect((await obraNoBanco(obra)).title).toBe('Já no ar');
    expect((await EdicaoPublicada.findById(obra._id).lean()).status).toBe('aprovando');

    await EdicaoPublicada.updateOne({ _id: obra._id }, { $set: { aprovandoEm: vencida() } });
    expect((await aprovar(obra)).status).toBe(200);
    expect((await obraNoBanco(obra)).title).toBe('Já no ar');
    expect(await EdicaoPublicada.findById(obra._id)).toBeNull();
  });

  it('a releitura depois de aplicar falhou: a aprovação vale e a edição não volta para a fila', async () => {
    const autor = await criarAutor();
    const obra = await criarObra(autor);
    await salvarTexto('obras', obra, autor.token, { title: 'Relida' });
    await enviar('obras', obra, autor.token);
    const original = Series.findById;
    let leituras = 0;
    vi.spyOn(Series, 'findById').mockImplementation(function (...args) {
      leituras += 1;
      // 1ª: a leitura antes de aplicar; 2ª: a releitura para a resposta.
      if (leituras === 2) return { lean: () => Promise.reject(new Error('leitura caiu')) };
      return original.apply(Series, args);
    });
    const r = await servico.aprovar(String(obra._id));
    expect(r.doc).toBeNull();
    vi.restoreAllMocks();
    expect((await obraNoBanco(obra)).title).toBe('Relida');
    expect(await EdicaoPublicada.findById(obra._id)).toBeNull();
  });

  it('em análise, salvar a sinopse é 403 antes de traduzir (a tradução custa)', async () => {
    const autor = await criarAutor();
    const obra = await criarObra(autor);
    await salvarTexto('obras', obra, autor.token, { title: 'Na fila' });
    await enviar('obras', obra, autor.token);
    const traduzir = vi.fn(tradutor);
    translationService.__setTranslatorForTests(traduzir);
    expect((await salvarTexto('obras', obra, autor.token, { description: 'Sinopse que não entra' })).status).toBe(403);
    expect(traduzir).not.toHaveBeenCalled();
  });

  it('o admin muda as legendas bem na hora da aprovação: tenta de novo por cima do que ficou no ar', async () => {
    const autor = await criarAutor();
    const obra = await criarObra(autor);
    const ep = await criarCapitulo(obra, { extra: { subtitles: [{ language: 'pt', url: url('lorflux/x/ep/legenda-pt.vtt') }] } });
    await com(request(app).put(`${M}/episodios/${ep._id}/legendas/es`), autor.token).attach('arquivo', SRT, 'es.srt');
    await enviar('episodios', ep, autor.token);
    const original = Episode.findOneAndUpdate;
    let tentativas = 0;
    vi.spyOn(Episode, 'findOneAndUpdate').mockImplementation(function (filtro, update, opcoes) {
      if (update && update.$set && update.$set.subtitles) {
        tentativas += 1;
        if (tentativas === 1) {
          // Entre a leitura e a gravação, o admin põe a legenda zh.
          return {
            lean: async () => {
              await Episode.updateOne({ _id: ep._id }, { $push: { subtitles: { language: 'zh', url: url('lorflux/x/ep/legenda-zh.vtt') } } });
              return original.call(Episode, filtro, update, opcoes).lean();
            },
          };
        }
      }
      return original.call(Episode, filtro, update, opcoes);
    });
    expect((await aprovar(ep)).status).toBe(200);
    expect(tentativas).toBe(2);
    expect((await capNoBanco(ep)).subtitles.map(s => s.language)).toEqual(['pt', 'zh', 'es']);
    expect(apagados).not.toContain('lorflux/x/ep/legenda-zh.vtt');
  });

  it('a lista de legendas muda em todas as 3 tentativas: 409, nada muda e a edição volta para a fila', async () => {
    const autor = await criarAutor();
    const obra = await criarObra(autor);
    const ep = await criarCapitulo(obra, { extra: { subtitles: [{ language: 'pt', url: url('lorflux/x/ep2/legenda-pt.vtt') }] } });
    await com(request(app).put(`${M}/episodios/${ep._id}/legendas/es`), autor.token).attach('arquivo', SRT, 'es.srt');
    await enviar('episodios', ep, autor.token);
    const original = Episode.findOneAndUpdate;
    let tentativas = 0;
    vi.spyOn(Episode, 'findOneAndUpdate').mockImplementation(function (filtro, update, opcoes) {
      if (update && update.$set && update.$set.subtitles) {
        tentativas += 1;
        return { lean: async () => null }; // a lista no ar nunca é a que foi lida
      }
      return original.call(Episode, filtro, update, opcoes);
    });
    expect((await aprovar(ep)).status).toBe(409);
    expect(tentativas).toBe(3);
    vi.restoreAllMocks();
    const ed = await EdicaoPublicada.findById(ep._id).lean();
    expect(ed.status).toBe('enviada');
    expect(ed.aprovandoEm).toBeUndefined();
    expect((await fila()).some(i => String(i.id) === String(ep._id))).toBe(true);
    expect((await capNoBanco(ep)).subtitles.map(s => s.language)).toEqual(['pt']);
  });

  it('o admin move o capítulo para outra obra: a edição acompanha, a fila mostra a obra nova e a devolução vai para o canal dela', async () => {
    vi.spyOn(notificationService, 'notifyEpisodePublished').mockResolvedValue(undefined);
    vi.spyOn(recommendationService, 'dispararRecalculo').mockReturnValue(undefined);
    const autor = await criarAutor();
    const obraA = await criarObra(autor);
    const canalB = await Channel.create({ ownerId: autor.user._id, name: `Canal B Edicao ${Date.now()}` });
    const obraB = await criarObra(autor, { extra: { channelId: canalB._id } });
    const ep = await criarCapitulo(obraA);
    await salvarTexto('episodios', ep, autor.token, { title: 'Capítulo renomeado' });
    await enviar('episodios', ep, autor.token);

    const mover = await com(request(app).put(`/api/content/episodes/${ep._id}`), admin()).send({ seriesId: String(obraB._id) });
    expect(mover.status).toBe(200);
    expect(String((await EdicaoPublicada.findById(ep._id).lean()).seriesId)).toBe(String(obraB._id));
    expect(String((await fila()).find(i => String(i.id) === String(ep._id)).serie.id)).toBe(String(obraB._id));

    // Mesmo que a edição não tenha acompanhado, a fila e a devolução usam a obra de agora.
    await EdicaoPublicada.updateOne({ _id: ep._id }, { $set: { seriesId: obraA._id } });
    expect(String((await fila()).find(i => String(i.id) === String(ep._id)).serie.id)).toBe(String(obraB._id));
    expect((await devolver(ep, 'O título do capítulo está errado.')).status).toBe(200);
    const msg = await MensagemPortal.findOne({ refId: ep._id }).lean();
    expect(msg).toMatchObject({ refTipo: 'episode', texto: 'O título do capítulo está errado.' });
    expect(String(msg.canalId)).toBe(String(canalB._id));
  });
});
