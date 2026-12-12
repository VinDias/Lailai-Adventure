/**
 * Fase 7, frente B, itens 1 e 2: legendas e capas por idioma
 * (routes/midiaPorIdioma.js + services/midiaPorIdiomaService.js).
 *
 * O QUE ESTE ARQUIVO GARANTE:
 * - SRT vira WebVTT (vírgula dos milésimos, cabeçalho); VTT passa; arquivo
 *   sem horários, binário, fora de UTF-8 ou acima de 1 MB é recusado;
 * - o autor sobe a legenda de cada idioma no próprio rascunho, a troca
 *   apaga o arquivo antigo do Bunny, e dois idiomas enviados ao mesmo tempo
 *   ficam os dois (um update por idioma, nunca a lista inteira);
 * - outro autor recebe 404, sem login 401, rascunho enviado para aprovação
 *   403 para o autor; admin mexe em qualquer um. Desde a fase 8 (item 1), o
 *   que o autor muda em obra no ar ou capítulo no ar de obra de vídeo vai
 *   para a edição pendente e o ar não muda (fluxo inteiro em
 *   tests/backend/edicaoPublicada.test.js); capítulo de quadrinhos no ar
 *   continua 403;
 * - o GET da legenda segue a MESMA porta do vídeo: episódio pago sem direito
 *   não entrega o texto, e a lista de episódios não vaza a legenda de quem
 *   não pode assistir;
 * - capa por idioma da obra e do episódio: tipo conferido pelo conteúdo,
 *   troca e remoção apagam o arquivo, fallback fica com o cliente.
 *
 * Bunny e CDN: nenhum pedido sai daqui (envio, apagar e leitura falsos).
 * O QUE NÃO GARANTE: a tela (tests/frontend/legendasNoPlayer.test.tsx) nem o
 * Bunny de verdade (CORS do CDN: o player lê pela API justamente por isso).
 */
const request = require('supertest');
const bcrypt = require('bcrypt');
const sharp = require('sharp');
const db = require('../helpers/db');
const auth = require('../helpers/auth');

let app, Episode, Series, Channel, User, bunny, servico;

const CDN = 'cdn-midia-idioma-teste.b-cdn.net';
const url = (c) => `https://${CDN}/${c}`;
let noBunny;
let apagados;

const ambiente = {};
beforeAll(async () => {
  for (const k of ['BUNNY_STORAGE_ZONE', 'BUNNY_STORAGE_KEY', 'BUNNY_STORAGE_HOSTNAME']) ambiente[k] = process.env[k];
  process.env.BUNNY_STORAGE_ZONE = 'zona-midia-teste';
  process.env.BUNNY_STORAGE_KEY = 'chave-midia-teste';
  process.env.BUNNY_STORAGE_HOSTNAME = CDN;
  await db.connect();
  app = require('../../server');
  Episode = require('../../models/Episode');
  Series = require('../../models/Series');
  Channel = require('../../models/Channel');
  User = require('../../models/User');
  bunny = require('../../utils/bunnyStorage');
  servico = require('../../services/midiaPorIdiomaService');
  await auth.createUsers(app);
});
afterAll(async () => {
  for (const [k, v] of Object.entries(ambiente)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  bunny.__setUploaderForTests(null);
  bunny.__setDeleterForTests(null);
  await db.closeDatabase();
});
beforeEach(() => {
  noBunny = new Map();
  apagados = [];
  bunny.__setUploaderForTests(async (buffer, caminho) => { noBunny.set(caminho, buffer); return url(caminho); });
  bunny.__setDeleterForTests(async (caminho) => { apagados.push(caminho); noBunny.delete(caminho); });
});

const SRT = Buffer.from('1\n00:00:01,000 --> 00:00:03,500\nOlá, mundo\n\n2\n00:00:04,000 --> 00:00:06,000\nSegunda fala\n', 'utf8');
const VTT = Buffer.from('WEBVTT\n\n00:01.000 --> 00:03.000\nHello\n', 'utf8');
let jpegCache, pngCache;
const jpeg = async () => (jpegCache ||= await sharp({ create: { width: 400, height: 640, channels: 3, background: '#aa5522' } }).jpeg().toBuffer());
const png = async () => (pngCache ||= await sharp({ create: { width: 400, height: 640, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } }).png().toBuffer());

let contador = 0;
async function criarAutor() {
  contador += 1;
  const email = `midia-${contador}-${Date.now()}@lorflux.test`;
  const user = await User.create({ email, passwordHash: await bcrypt.hash('Senha@123', 4), nome: `Autor ${contador}`, role: 'user' });
  const login = await request(app).post('/api/auth/login').send({ email, password: 'Senha@123' });
  const canal = await Channel.create({ ownerId: user._id, name: `Canal Midia ${contador} ${Date.now()}` });
  return { token: login.body.accessToken, canal };
}
async function criarEpisodio({ canalId = null, status = 'draft', submittedAt = null, serieExtra = {}, extra = {} } = {}) {
  contador += 1;
  const series = await Series.create({ title: `Obra Midia ${contador}`, content_type: 'vcine', channelId: canalId, isPublished: status === 'published', genre: 'Drama', content_rating: 'teen', ...serieExtra });
  const episode = await Episode.create({ seriesId: series._id, episode_number: 2, title: 'EP2', status, submittedAt, ...extra });
  return { series, episode };
}
const com = (req, token) => (token ? req.set('Authorization', `Bearer ${token}`) : req);
const R = '/api/midia-idioma';
const subirLegenda = (ep, l, token, buf = SRT, nome = 'leg.srt') => com(request(app).put(`${R}/episodios/${ep._id}/legendas/${l}`), token).attach('arquivo', buf, nome);
const caminho = (u) => u.replace(`https://${CDN}/`, '');
const ler = (ep) => Episode.findById(ep._id).lean();

describe('paraWebVtt', () => {
  it('SRT vira WebVTT: cabeçalho e ponto nos milésimos, texto intacto', () => {
    const vtt = servico.paraWebVtt(SRT);
    expect(vtt.startsWith('WEBVTT\n\n')).toBe(true);
    expect(vtt).toContain('00:00:01.000 --> 00:00:03.500');
    expect(vtt).toContain('Olá, mundo');
    expect(vtt).not.toMatch(/\d,\d{3}/);
  });
  it('a vírgula do TEXTO não vira ponto, só a do horário', () => {
    const vtt = servico.paraWebVtt(Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nUm, dois, 3,5 reais\n', 'utf8'));
    expect(vtt).toContain('Um, dois, 3,5 reais');
  });
  it('VTT passa como está; BOM e CRLF são tratados', () => {
    expect(servico.paraWebVtt(VTT)).toBe(VTT.toString());
    const bom = Buffer.concat([Buffer.from('﻿'), Buffer.from(SRT.toString().replace(/\n/g, '\r\n'))]);
    expect(servico.paraWebVtt(bom)).toContain('00:00:01.000 --> 00:00:03.500');
  });
  it('recusa: vazio, sem horários, binário, fora de UTF-8 e grande demais', () => {
    expect(() => servico.paraWebVtt(Buffer.alloc(0))).toThrow(/Envie o arquivo/);
    expect(() => servico.paraWebVtt(Buffer.from('só texto, sem horário'))).toThrow(/horários/);
    expect(() => servico.paraWebVtt(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]))).toThrow(/não é uma legenda/);
    expect(() => servico.paraWebVtt(Buffer.from([0x31, 0x0a, 0xe9, 0xe9]))).toThrow(/UTF-8/);
    expect(() => servico.paraWebVtt(Buffer.alloc(1024 * 1024 + 1, 0x61))).toThrow(/grande demais/);
  });
});

describe('legendas: autor no próprio rascunho', () => {
  it('sobe, grava só aquele idioma, e o arquivo no Bunny é WebVTT', async () => {
    const autor = await criarAutor();
    const { episode } = await criarEpisodio({ canalId: autor.canal._id });
    const res = await subirLegenda(episode, 'en', autor.token);
    expect(res.status).toBe(200);
    expect(res.body.subtitles).toHaveLength(1);
    expect(res.body.subtitles[0]).toMatchObject({ language: 'en' });
    const doc = await ler(episode);
    expect(doc.subtitles).toHaveLength(1);
    const guardado = noBunny.get(caminho(doc.subtitles[0].url)).toString();
    expect(guardado.startsWith('WEBVTT')).toBe(true);
    expect(doc.subtitles[0].url).toMatch(/legenda-en\.vtt$/);
  });

  it('trocar a legenda do idioma mantém UMA entrada e apaga o arquivo antigo', async () => {
    const autor = await criarAutor();
    const { episode } = await criarEpisodio({ canalId: autor.canal._id });
    await subirLegenda(episode, 'pt', autor.token);
    const antes = (await ler(episode)).subtitles[0].url;
    const res = await subirLegenda(episode, 'pt', autor.token, VTT, 'nova.vtt');
    expect(res.status).toBe(200);
    const depois = (await ler(episode)).subtitles;
    expect(depois).toHaveLength(1);
    expect(depois[0].url).not.toBe(antes);
    expect(apagados).toEqual([caminho(antes)]);
  });

  it('quatro idiomas ao MESMO tempo: ficam os quatro, sem repetir idioma', async () => {
    const autor = await criarAutor();
    const { episode } = await criarEpisodio({ canalId: autor.canal._id });
    const rs = await Promise.all(['pt', 'en', 'es', 'zh'].map(l => subirLegenda(episode, l, autor.token)));
    rs.forEach(r => expect(r.status).toBe(200));
    const doc = await ler(episode);
    expect(doc.subtitles.map(s => s.language).sort()).toEqual(['en', 'es', 'pt', 'zh']);
  });

  it('o MESMO idioma duas vezes ao mesmo tempo: uma entrada só', async () => {
    const autor = await criarAutor();
    const { episode } = await criarEpisodio({ canalId: autor.canal._id });
    await Promise.all([subirLegenda(episode, 'en', autor.token), subirLegenda(episode, 'en', autor.token), subirLegenda(episode, 'en', autor.token)]);
    expect((await ler(episode)).subtitles).toHaveLength(1);
  });

  it('remover apaga o arquivo e a entrada; remover o que não existe é 404', async () => {
    const autor = await criarAutor();
    const { episode } = await criarEpisodio({ canalId: autor.canal._id });
    await subirLegenda(episode, 'es', autor.token);
    const u = (await ler(episode)).subtitles[0].url;
    const res = await com(request(app).delete(`${R}/episodios/${episode._id}/legendas/es`), autor.token);
    expect(res.status).toBe(200);
    expect((await ler(episode)).subtitles).toHaveLength(0);
    expect(apagados).toEqual([caminho(u)]);
    const de_novo = await com(request(app).delete(`${R}/episodios/${episode._id}/legendas/es`), autor.token);
    expect(de_novo.status).toBe(404);
  });

  it('idioma fora dos quatro e arquivo ruim são 400, sem gravar nada', async () => {
    const autor = await criarAutor();
    const { episode } = await criarEpisodio({ canalId: autor.canal._id });
    expect((await subirLegenda(episode, 'fr', autor.token)).status).toBe(400);
    const ruim = await subirLegenda(episode, 'en', autor.token, Buffer.from('nada de horario'), 'x.srt');
    expect(ruim.status).toBe(400);
    expect(ruim.body.error).toMatch(/horários/);
    expect((await ler(episode)).subtitles).toHaveLength(0);
    expect(noBunny.size).toBe(0);
  });
});

describe('legendas: quem pode e quem não pode', () => {
  it('outro autor 404, leitor comum 404, sem login 401; nada muda', async () => {
    const dono = await criarAutor();
    const outro = await criarAutor();
    const { episode } = await criarEpisodio({ canalId: dono.canal._id });
    expect((await subirLegenda(episode, 'en', outro.token)).status).toBe(404);
    expect((await subirLegenda(episode, 'en', auth.getToken('user'))).status).toBe(404);
    expect((await subirLegenda(episode, 'en', null)).status).toBe(401);
    expect((await ler(episode)).subtitles).toHaveLength(0);
  });

  it('episódio enviado para aprovação ou de quadrinhos no ar: autor 403; admin consegue', async () => {
    const autor = await criarAutor();
    const quadrinhoNoAr = await criarEpisodio({ canalId: autor.canal._id, status: 'published', serieExtra: { content_type: 'hiqua' } });
    const enviado = await criarEpisodio({ canalId: autor.canal._id, submittedAt: new Date() });
    for (const { episode } of [quadrinhoNoAr, enviado]) {
      const r = await subirLegenda(episode, 'en', autor.token);
      expect(r.status).toBe(403);
      expect((await ler(episode)).subtitles).toHaveLength(0);
      const adm = await subirLegenda(episode, 'en', auth.getToken('admin'));
      expect(adm.status).toBe(200);
      expect((await ler(episode)).subtitles).toHaveLength(1);
    }
  });

  it('fase 8: episódio de vídeo no ar: a legenda do autor vai para a edição pendente e o ar não muda; admin grava direto', async () => {
    const autor = await criarAutor();
    const { episode } = await criarEpisodio({ canalId: autor.canal._id, status: 'published' });
    const r = await subirLegenda(episode, 'en', autor.token);
    expect(r.status).toBe(200);
    expect(r.body.edicao).toMatchObject({ alvo: 'episodio', status: 'editando' });
    expect(r.body.edicao.mudancas.legendas.en.url).toMatch(/legenda-en\.vtt$/);
    expect((await ler(episode)).subtitles).toHaveLength(0);
    const adm = await subirLegenda(episode, 'pt', auth.getToken('admin'));
    expect(adm.status).toBe(200);
    expect((await ler(episode)).subtitles.map(s => s.language)).toEqual(['pt']);
  });

  it('episódio que sai do rascunho no meio do envio: nada é gravado e o arquivo some do Bunny', async () => {
    const autor = await criarAutor();
    const { episode } = await criarEpisodio({ canalId: autor.canal._id });
    bunny.__setUploaderForTests(async (buffer, c) => {
      await Episode.updateOne({ _id: episode._id }, { $set: { submittedAt: new Date() } }); // "Enviar para aprovação" no meio
      noBunny.set(c, buffer);
      return url(c);
    });
    const r = await subirLegenda(episode, 'en', autor.token);
    expect(r.status).toBe(409);
    expect((await ler(episode)).subtitles).toHaveLength(0);
    expect(noBunny.size).toBe(0);
  });
});

describe('GET da legenda e lista de episódios seguem a porta do vídeo', () => {
  let fetchOriginal;
  beforeEach(() => {
    fetchOriginal = global.fetch;
    global.fetch = async (u) => {
      const c = String(u).replace(`https://${CDN}/`, '');
      if (!noBunny.has(c)) return { ok: false, status: 404, text: async () => '' };
      return { ok: true, status: 200, text: async () => noBunny.get(c).toString() };
    };
  });
  afterEach(() => { global.fetch = fetchOriginal; });

  it('episódio gratuito publicado: qualquer um lê o WebVTT, no tipo certo', async () => {
    const autor = await criarAutor();
    const { episode } = await criarEpisodio({ canalId: autor.canal._id });
    await subirLegenda(episode, 'pt', autor.token);
    await Series.updateOne({ _id: episode.seriesId }, { $set: { isPublished: true } });
    await Episode.updateOne({ _id: episode._id }, { $set: { status: 'published' } });
    const res = await request(app).get(`${R}/episodios/${episode._id}/legendas/pt`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/vtt/);
    expect(res.text.startsWith('WEBVTT')).toBe(true);
    expect((await request(app).get(`${R}/episodios/${episode._id}/legendas/en`)).status).toBe(404);
    expect((await request(app).get(`${R}/episodios/${episode._id}/legendas/xx`)).status).toBe(404);
    expect((await request(app).get(`${R}/episodios/naoeumid/legendas/pt`)).status).toBe(404);
  });

  it('episódio pago: visitante recebe 403 com o código do convite, sem o texto; assinante lê', async () => {
    const admin = auth.getToken('admin');
    const { series, episode } = await criarEpisodio({ status: 'published', serieExtra: { isPremium: true } });
    await subirLegenda(episode, 'en', admin);
    const visitante = await request(app).get(`${R}/episodios/${episode._id}/legendas/en`);
    expect(visitante.status).toBe(403);
    expect(visitante.body.code).toBe('login_necessario');
    expect(visitante.text).not.toContain('WEBVTT');
    const comum = await com(request(app).get(`${R}/episodios/${episode._id}/legendas/en`), auth.getToken('user'));
    expect(comum.status).toBe(403);
    expect(comum.body.code).toBe('assinatura_necessaria');
    const premium = await com(request(app).get(`${R}/episodios/${episode._id}/legendas/en`), auth.getToken('premium'));
    expect(premium.status).toBe(200);

    // A lista: quem não pode assistir não recebe a legenda, mas recebe a capa por idioma (vitrine).
    await servico.salvarCapaDoEpisodio({ user: { id: 'x', role: 'admin' }, episodeId: String(episode._id), idioma: 'en', buffer: await jpeg() });
    const listaVisitante = await request(app).get(`/api/content/series/${series._id}/episodes`);
    expect(listaVisitante.status).toBe(200);
    expect(listaVisitante.body[0].subtitles).toBeUndefined();
    expect(listaVisitante.body[0].thumbnailByLang.en).toMatch(/capa-en\.jpg$/);
    const listaPremium = await com(request(app).get(`/api/content/series/${series._id}/episodes`), auth.getToken('premium'));
    expect(listaPremium.body[0].subtitles.map(s => s.language)).toEqual(['en']);
  });

  it('rascunho: só admin e o dono leem; visitante recebe 404', async () => {
    const autor = await criarAutor();
    const { episode } = await criarEpisodio({ canalId: autor.canal._id });
    await subirLegenda(episode, 'pt', autor.token);
    expect((await request(app).get(`${R}/episodios/${episode._id}/legendas/pt`)).status).toBe(404);
    expect((await com(request(app).get(`${R}/episodios/${episode._id}/legendas/pt`), autor.token)).status).toBe(200);
  });

  it('CDN fora do ar: 502, e URL que não é do nosso CDN nunca é buscada', async () => {
    const admin = auth.getToken('admin');
    const { episode } = await criarEpisodio({ status: 'published', serieExtra: { isPublished: true } });
    await Episode.updateOne({ _id: episode._id }, { $set: { subtitles: [{ language: 'pt', url: 'https://outro-site.example/x.vtt' }] } });
    let buscou = false;
    global.fetch = async () => { buscou = true; return { ok: true, status: 200, text: async () => 'WEBVTT' }; };
    expect((await com(request(app).get(`${R}/episodios/${episode._id}/legendas/pt`), admin)).status).toBe(404);
    expect(buscou).toBe(false);

    await subirLegenda(episode, 'en', admin);
    global.fetch = async () => ({ ok: false, status: 503, text: async () => '' });
    expect((await com(request(app).get(`${R}/episodios/${episode._id}/legendas/en`), admin)).status).toBe(502);
  });

  // Achado da revisao de 07/12/2026: o fetch ao CDN nao tinha tempo limite. Num
  // processo unico (pm2 fork, 1 instancia), CDN que nao responde prendia o
  // leitor para sempre.
  describe('CDN que nao responde', () => {
    let tempoOriginal;
    beforeEach(() => { tempoOriginal = process.env.LEGENDA_FETCH_TIMEOUT_MS; process.env.LEGENDA_FETCH_TIMEOUT_MS = '150'; });
    afterEach(() => { if (tempoOriginal === undefined) delete process.env.LEGENDA_FETCH_TIMEOUT_MS; else process.env.LEGENDA_FETCH_TIMEOUT_MS = tempoOriginal; });

    // fetch falso que obedece ao AbortSignal, como o de verdade
    const pendurar = (signal) => new Promise((_, rejeitar) => {
      if (!signal) return; // sem sinal nunca resolve: e o defeito
      signal.addEventListener('abort', () => rejeitar(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    });

    it('cabecalho nunca chega: responde 502 limpo dentro do prazo, sem pendurar', async () => {
      const admin = auth.getToken('admin');
      const { episode } = await criarEpisodio({ status: 'published', serieExtra: { isPublished: true } });
      await subirLegenda(episode, 'en', admin);
      global.fetch = (u, opts = {}) => pendurar(opts.signal);
      const t0 = Date.now();
      const r = await com(request(app).get(`${R}/episodios/${episode._id}/legendas/en`), admin);
      expect(r.status).toBe(502);
      expect(r.body.error).toMatch(/legenda/i);
      expect(Date.now() - t0).toBeLessThan(2000);
    }, 3000);

    it('corpo trava no meio: tambem 502 no prazo', async () => {
      const admin = auth.getToken('admin');
      const { episode } = await criarEpisodio({ status: 'published', serieExtra: { isPublished: true } });
      await subirLegenda(episode, 'en', admin);
      global.fetch = async (u, opts = {}) => ({ ok: true, status: 200, text: () => pendurar(opts.signal) });
      const r = await com(request(app).get(`${R}/episodios/${episode._id}/legendas/en`), admin);
      expect(r.status).toBe(502);
    }, 3000);

    it('erro de rede (conexao recusada) tambem e 502, nao 500', async () => {
      const admin = auth.getToken('admin');
      const { episode } = await criarEpisodio({ status: 'published', serieExtra: { isPublished: true } });
      await subirLegenda(episode, 'en', admin);
      global.fetch = async () => { throw new TypeError('fetch failed'); };
      expect((await com(request(app).get(`${R}/episodios/${episode._id}/legendas/en`), admin)).status).toBe(502);
    });
  });
});

describe('capas por idioma', () => {
  const subirCapaEp = (ep, l, token, buf, nome = 'capa.jpg') => com(request(app).put(`${R}/episodios/${ep._id}/capa/${l}`), token).attach('arquivo', buf, nome);
  const subirCapaObra = (s, l, token, buf, nome = 'capa.jpg') => com(request(app).put(`${R}/obras/${s._id}/capa/${l}`), token).attach('arquivo', buf, nome);

  it('capa da OBRA por idioma: grava só o idioma pedido, a original fica, troca apaga a antiga', async () => {
    const autor = await criarAutor();
    const { series } = await criarEpisodio({ canalId: autor.canal._id, serieExtra: { cover_image: 'https://externo.example/original.jpg' } });
    const r1 = await subirCapaObra(series, 'en', autor.token, await jpeg());
    expect(r1.status).toBe(200);
    let doc = await Series.findById(series._id).lean();
    expect(doc.cover_image).toBe('https://externo.example/original.jpg');
    expect(doc.coverByLang.en).toMatch(/capa-en-.*\.jpg$/);
    expect(doc.coverByLang.pt).toBe('');
    const primeira = doc.coverByLang.en;
    await subirCapaObra(series, 'en', autor.token, await png(), 'nova.png');
    doc = await Series.findById(series._id).lean();
    expect(doc.coverByLang.en).toMatch(/\.png$/);
    expect(apagados).toEqual([caminho(primeira)]);
  });

  it('capa do EPISÓDIO por idioma e remoção', async () => {
    const autor = await criarAutor();
    const { episode } = await criarEpisodio({ canalId: autor.canal._id, extra: { thumbnail: 'https://externo.example/t.jpg' } });
    expect((await subirCapaEp(episode, 'zh', autor.token, await png(), 'c.png')).status).toBe(200);
    let doc = await ler(episode);
    expect(doc.thumbnail).toBe('https://externo.example/t.jpg');
    expect(doc.thumbnailByLang.zh).toMatch(/capa-zh\.png$/);
    const u = doc.thumbnailByLang.zh;
    const del = await com(request(app).delete(`${R}/episodios/${episode._id}/capa/zh`), autor.token);
    expect(del.status).toBe(200);
    doc = await ler(episode);
    expect(doc.thumbnailByLang.zh).toBe('');
    expect(apagados).toEqual([caminho(u)]);
    expect((await com(request(app).delete(`${R}/episodios/${episode._id}/capa/zh`), autor.token)).status).toBe(404);
  });

  it('arquivo que não é JPEG nem PNG, ou grande demais, é recusado pelo conteúdo', async () => {
    const autor = await criarAutor();
    const { series } = await criarEpisodio({ canalId: autor.canal._id });
    const falsa = await subirCapaObra(series, 'en', autor.token, Buffer.from('<svg></svg>'), 'capa.jpg');
    expect(falsa.status).toBe(400);
    const gif = await subirCapaObra(series, 'en', autor.token, Buffer.from('GIF89a......'), 'capa.jpg');
    expect(gif.status).toBe(400);
    const grande = await subirCapaObra(series, 'en', autor.token, Buffer.alloc(5 * 1024 * 1024 + 10, 1), 'capa.jpg');
    expect(grande.status).toBe(413);
    expect(noBunny.size).toBe(0);
  });

  it('obra no ar (fase 8): a capa do dono vai para a edição pendente e o ar não muda; enviada para aprovação 403; alheia 404; admin grava direto', async () => {
    const dono = await criarAutor();
    const outro = await criarAutor();
    const { series } = await criarEpisodio({ canalId: dono.canal._id, status: 'published' });
    const r = await subirCapaObra(series, 'en', dono.token, await jpeg());
    expect(r.status).toBe(200);
    expect(r.body.edicao.mudancas.capas.en).toMatch(/capa-en-.*\.jpg$/);
    expect((await Series.findById(series._id).lean()).coverByLang.en).toBe('');
    const naFila = await criarEpisodio({ canalId: dono.canal._id, serieExtra: { submittedAt: new Date() } });
    expect((await subirCapaObra(naFila.series, 'en', dono.token, await jpeg())).status).toBe(403);
    expect((await subirCapaObra(series, 'en', outro.token, await jpeg())).status).toBe(404);
    expect((await subirCapaObra(series, 'en', auth.getToken('admin'), await jpeg())).status).toBe(200);
    expect((await Series.findById(series._id).lean()).coverByLang.en).toMatch(/capa-en-.*\.jpg$/);
  });

  it('excluir o episódio e a obra apaga também as legendas e capas por idioma do Bunny', async () => {
    const autor = await criarAutor();
    const { series, episode } = await criarEpisodio({ canalId: autor.canal._id });
    await subirLegenda(episode, 'en', autor.token);
    await subirCapaEp(episode, 'en', autor.token, await jpeg());
    await subirCapaObra(series, 'en', autor.token, await jpeg());
    expect(noBunny.size).toBe(3);
    const del = await com(request(app).delete(`/api/portal/series/${series._id}`), autor.token).send({});
    expect(del.status).toBe(200);
    expect(noBunny.size).toBe(0);
  });
});
