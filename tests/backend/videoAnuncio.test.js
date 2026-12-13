/**
 * Fase 8, item 2 (proposta 804486): "Anúncio da Lorflux com vídeo enviado
 * direto no cadastro, tocando no anúncio de tela cheia". Combinado com o
 * cliente em 11 e 12/12/2026: até 10 s, sempre 9:16, convertido no envio para
 * H.264 em até 720x1280, arquivo acima de 50 MB recusado antes da conversão,
 * o vídeo toca só no anúncio pulável e a imagem fica opcional com vídeo.
 *
 * Código: services/anuncioVideoService.js, routes/ads.js, routes/content.js
 * (GET /api/content/ads), o ramo do anúncio em routes/bunnyWebhook.js e as
 * regras em shared/regrasVideoAnuncio.mjs.
 *
 * O QUE ESTE ARQUIVO GARANTE:
 * - o pedido de envio só sai para o admin e, antes de o vídeo existir no
 *   Bunny, recusa: arquivo acima de 50 MB (413), formato fora de MP4, MOV,
 *   WebM e MKV, duração acima de 10 s e proporção fora de 9:16 lidas pela
 *   tela; a autorização é a que o Bunny confere e não leva a chave;
 * - depois da conversão, a decisão é pela consulta ao vídeo no Bunny (a
 *   numeração do webhook é outra): dentro dos limites fica pronto e toca o
 *   MP4 de 720p ou a playlist HLS; fora (12 s, horizontal) é recusado com o
 *   motivo e sai do Bunny; vídeo de celular com rotação conta como vertical;
 *   conversão ou envio que falha vira erro com motivo; aviso fora de ordem não
 *   desfaz o pronto; Bunny fora do ar não derruba o webhook;
 * - o aviso de vídeo de anúncio nunca mexe em episódio;
 * - o cadastro aceita anúncio só com vídeo, recusa sem imagem e sem vídeo, e
 *   não aceita vídeo recusado (nem na edição); trocar, tirar ou excluir apaga
 *   o vídeo antigo, menos o que outro anúncio usa; vídeo não salvo é
 *   descartado (na hora ou depois de um dia, pela varredura);
 * - revisão de 13/12/2026: trocar um vídeo que já toca por outro ainda
 *   convertendo não se salva (409, o anúncio segue tocando); Bunny que falha
 *   ao apagar não faz o vídeo sumir de vista (o registro fica e a varredura
 *   tenta de novo); a limpeza acha o órfão com 20 ou mais vídeos em uso; o
 *   vídeo vazio sai do Bunny se a gravação falhar; vídeo que ninguém mediu é
 *   recusado; a varredura confere o vídeo cujo aviso se perdeu; o cliente do
 *   Bunny lê o JSON de verdade e desiste no prazo;
 * - o site recebe o anúncio sem vídeo EXATAMENTE como antes; com vídeo
 *   pronto, a URL assinada pela mesma conta do episódio; vídeo convertendo
 *   não toca, e anúncio sem imagem e sem vídeo pronto não sai.
 *
 * Bunny FALSO: utils/bunnyStream recebe um cliente de mentira e o `fetch`
 * global falha o teste se for chamado. O QUE NÃO GARANTE: o envio TUS (é do
 * navegador para o Bunny; tests/frontend/envioVideoTus.test.ts), a tela
 * (tests/frontend/videoAnuncio.test.tsx) e o comportamento real da
 * biblioteca do Bunny (MP4 de reserva, nomes das resoluções): isso se confere
 * em produção.
 */
const request = require('supertest');
const crypto = require('crypto');
const db = require('../helpers/db');
const auth = require('../helpers/auth');

let app, Ad, AnuncioVideo, Episode, Series, bunnyStream, anuncioVideoService, notificationService, recommendationService;

const BIBLIOTECA = '515151';
const CHAVE = 'chave-de-teste-nao-e-segredo';
const CDN = 'vz-anuncio-teste.b-cdn.net';
const SEGREDO_WEBHOOK = 'segredo-webhook-anuncio';
const CHAVE_TOKEN = 'chave-token-cdn-de-teste';
const MB = 1024 * 1024;

let criados, apagadosDoBunny, noBunny, consultas, chamadasDeRede, bunnyForaDoAr, apagarFalha;
const ambiente = {};
const VARIAVEIS = ['BUNNY_API_KEY', 'BUNNY_LIBRARY_ID', 'BUNNY_CDN_HOSTNAME', 'BUNNY_WEBHOOK_SECRET', 'BUNNY_TOKEN_KEY'];
let fetchReal;

beforeAll(async () => {
  await db.connect();
  app = require('../../server');
  Ad = require('../../models/Ad');
  AnuncioVideo = require('../../models/AnuncioVideo');
  Episode = require('../../models/Episode');
  Series = require('../../models/Series');
  bunnyStream = require('../../utils/bunnyStream');
  anuncioVideoService = require('../../services/anuncioVideoService');
  notificationService = require('../../services/notificationService');
  recommendationService = require('../../services/recommendationService');
  await auth.createUsers(app);
  for (const k of VARIAVEIS) ambiente[k] = process.env[k];
  fetchReal = global.fetch;
});
afterAll(async () => {
  for (const [k, v] of Object.entries(ambiente)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  bunnyStream.__setClientForTests(null);
  global.fetch = fetchReal;
  await db.closeDatabase();
});

let contador = 0;
beforeEach(async () => {
  process.env.BUNNY_API_KEY = CHAVE;
  process.env.BUNNY_LIBRARY_ID = BIBLIOTECA;
  process.env.BUNNY_CDN_HOSTNAME = CDN;
  process.env.BUNNY_WEBHOOK_SECRET = SEGREDO_WEBHOOK;
  process.env.BUNNY_TOKEN_KEY = CHAVE_TOKEN;
  criados = [];
  apagadosDoBunny = [];
  noBunny = new Map();
  consultas = [];
  chamadasDeRede = [];
  bunnyForaDoAr = false;
  apagarFalha = false;
  bunnyStream.__setFetchForTests(null);
  bunnyStream.__setClientForTests({
    createVideo: async (title) => {
      contador += 1;
      const id = `anuncio-falso-${contador}`;
      criados.push(title);
      noBunny.set(id, { status: 0 });
      return id;
    },
    getVideo: async (id) => {
      consultas.push(id);
      if (bunnyForaDoAr) throw new Error('Bunny fora do ar');
      return noBunny.has(id) ? { ...noBunny.get(id) } : null;
    },
    deleteVideo: async (id) => {
      if (apagarFalha) throw new Error('Bunny Stream respondeu 503 ao apagar o vídeo');
      apagadosDoBunny.push(id);
      noBunny.delete(id);
    },
  });
  global.fetch = async (url) => { chamadasDeRede.push(String(url)); throw new Error(`chamada de rede em teste: ${url}`); };
  await Ad.deleteMany({});
  await AnuncioVideo.deleteMany({});
  vi.restoreAllMocks();
});
afterEach(() => {
  expect(chamadasDeRede).toEqual([]);
});

const admin = () => ({ Authorization: `Bearer ${auth.getToken('admin')}` });
const usuario = () => ({ Authorization: `Bearer ${auth.getToken('user')}` });
const BOM = { tamanho: 8 * MB, tipo: 'video/mp4', nome: 'promo.mp4', duracao: 9.8, largura: 1080, altura: 1920 };
const pedir = (body = BOM, cab = admin()) => request(app).post('/api/admin/ads/videos/autorizacao').set(cab).send(body);
const webhook = (videoId, status) => request(app).post('/api/bunny/webhook').set('x-webhook-token', SEGREDO_WEBHOOK).send({ VideoGuid: videoId, Status: status });
const ler = (videoId) => AnuncioVideo.findOne({ videoId }).lean();
const VERTICAL_PRONTO = { status: 4, length: 10, width: 1080, height: 1920, rotation: null, availableResolutions: '240p,360p,480p,720p,1080p', hasMP4Fallback: true, thumbnailFileName: 'thumbnail.jpg' };

/** Pede o envio e deixa o vídeo como o Bunny o teria depois da conversão. */
async function videoConvertido(noFimDaConversao = VERTICAL_PRONTO, body = BOM) {
  const r = await pedir(body);
  expect(r.status).toBe(200);
  noBunny.set(r.body.videoId, { ...noFimDaConversao });
  const w = await webhook(r.body.videoId, 3);
  expect(w.status).toBe(200);
  return r.body.videoId;
}

/** Bunny Token Authentication, escrita aqui a partir da documentação (como em signedUrlContrato.test.js). */
function tokenEsperado(chave, caminho, expira) {
  return crypto.createHash('md5').update(chave + caminho + expira).digest('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

// ═══════════════════════════════════════════════════════════════════════════
describe('pedido de envio: conferido antes de o vídeo existir no Bunny', () => {
  it('só o admin: sem login 401, conta comum 403, e o Bunny não é chamado', async () => {
    expect((await request(app).post('/api/admin/ads/videos/autorizacao').send(BOM)).status).toBe(401);
    expect((await pedir(BOM, usuario())).status).toBe(403);
    expect(criados).toEqual([]);
    expect(await AnuncioVideo.countDocuments()).toBe(0);
  });

  it('acima de 50 MB: 413 e nada é criado no Bunny; exatamente 50 MB passa', async () => {
    const grande = await pedir({ ...BOM, tamanho: 50 * MB + 1 });
    expect(grande.status).toBe(413);
    expect(grande.body.error).toMatch(/limite é 50 MB/);
    const muitoGrande = await pedir({ ...BOM, tamanho: 300 * MB });
    expect(muitoGrande.status).toBe(413);
    expect(criados).toEqual([]);
    expect(await AnuncioVideo.countDocuments()).toBe(0);

    const limite = await pedir({ ...BOM, tamanho: 50 * MB });
    expect(limite.status).toBe(200);
    expect(criados).toHaveLength(1);
  });

  it('formato: MP4, MOV, WebM e MKV passam (pelo tipo ou pela extensão); AVI, imagem e tamanho inválido são 400 sem chamar o Bunny', async () => {
    for (const [tipo, nome] of [['video/avi', 'a.avi'], ['image/png', 'a.png'], ['', 'sem-extensao'], ['application/octet-stream', 'a.exe']]) {
      const r = await pedir({ ...BOM, tipo, nome });
      expect(r.status).toBe(400);
      expect(r.body.error).toMatch(/Formato não aceito/);
    }
    for (const tamanho of [0, -5, 1.5, 'grande', null]) {
      expect((await pedir({ ...BOM, tamanho })).status).toBe(400);
    }
    expect(criados).toEqual([]);

    for (const [tipo, nome] of [['video/mp4', 'a.mp4'], ['video/quicktime', 'a.mov'], ['video/webm', 'a.webm'], ['video/x-matroska', 'a.mkv'], ['', 'b.MOV'], ['', 'c.mkv']]) {
      const r = await pedir({ ...BOM, tipo, nome });
      expect(r.status).toBe(200);
    }
    const tipos = (await AnuncioVideo.find().lean()).map(v => v.tipo).sort();
    expect(tipos).toEqual(['video/mp4', 'video/quicktime', 'video/quicktime', 'video/webm', 'video/x-matroska', 'video/x-matroska']);
  });

  it('duração e proporção lidas pela tela: 12 s e 1920x1080 são 400 com o motivo; 10,4 s e 1088x1920 passam; sem medidas, passa (o Bunny confere depois)', async () => {
    const longo = await pedir({ ...BOM, duracao: 12 });
    expect(longo.status).toBe(400);
    expect(longo.body.error).toMatch(/12 s; o limite é 10 s/);
    const horizontal = await pedir({ ...BOM, largura: 1920, altura: 1080 });
    expect(horizontal.status).toBe(400);
    expect(horizontal.body.error).toMatch(/horizontal \(1920x1080\)/);
    const quadrado = await pedir({ ...BOM, largura: 1080, altura: 1080 });
    expect(quadrado.status).toBe(400);
    const celular20por9 = await pedir({ ...BOM, largura: 1080, altura: 2400 });
    expect(celular20por9.status).toBe(400);
    expect(celular20por9.body.error).toMatch(/não está em 9:16/);
    expect(criados).toEqual([]);

    expect((await pedir({ ...BOM, duracao: 10.4 })).status).toBe(200);
    expect((await pedir({ ...BOM, largura: 1088, altura: 1920 })).status).toBe(200);
    expect((await pedir({ tamanho: 3 * MB, tipo: 'video/webm', nome: 'sem-medidas.webm' })).status).toBe(200);
    expect(criados).toHaveLength(3);
  });

  // Decisão do Fellipe (13/12/2026): MANTER 10,5 s na tela. Limite exato.
  it('decisão 13/12: na autorização, 10,5 s passa e 10,51 s é 400 (nada criado no Bunny)', async () => {
    expect((await pedir({ ...BOM, duracao: 10.51 })).status).toBe(400);
    expect(criados).toEqual([]);
    expect((await pedir({ ...BOM, duracao: 10.5 })).status).toBe(200);
    expect(criados).toHaveLength(1);
  });

  it('a autorização é a que o Bunny confere (SHA256 de biblioteca + chave + validade + vídeo) e não traz a chave', async () => {
    const r = await pedir();
    expect(r.status).toBe(200);
    const { videoId, assinatura, expira, libraryId, endpoint, tamanhoMaximo } = r.body;
    expect(libraryId).toBe(BIBLIOTECA);
    expect(endpoint).toBe('https://video.bunnycdn.com/tusupload');
    expect(tamanhoMaximo).toBe(50 * MB);
    expect(assinatura).toBe(crypto.createHash('sha256').update(`${BIBLIOTECA}${CHAVE}${expira}${videoId}`).digest('hex'));
    expect(JSON.stringify(r.body)).not.toContain(CHAVE);
    expect(criados[0]).toBe('Anúncio - promo.mp4');
    expect(await ler(videoId)).toMatchObject({ estado: 'enviando', tamanho: 8 * MB, tipo: 'video/mp4', informado: { duracao: 9.8, largura: 1080, altura: 1920 } });
  });

  it('sem Bunny configurado: 503, nada criado', async () => {
    delete process.env.BUNNY_API_KEY;
    const r = await pedir();
    expect(r.status).toBe(503);
    expect(criados).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe('depois da conversão: conferido de novo com as medidas do Bunny', () => {
  it('dentro dos limites: pronto; toca o MP4 de 720p quando a biblioteca gera MP4, senão a playlist HLS', async () => {
    const comMp4 = await videoConvertido();
    expect(await ler(comMp4)).toMatchObject({ estado: 'pronto', motivo: null, arquivo: 'play_720p.mp4', capa: 'thumbnail.jpg', medido: { duracao: 10, largura: 1080, altura: 1920 } });
    expect(apagadosDoBunny).toEqual([]);

    const semMp4 = await videoConvertido({ ...VERTICAL_PRONTO, hasMP4Fallback: false });
    expect((await ler(semMp4)).arquivo).toBe('playlist.m3u8');
    const semResolucao720 = await videoConvertido({ ...VERTICAL_PRONTO, availableResolutions: '240p,360p' });
    expect((await ler(semResolucao720)).arquivo).toBe('playlist.m3u8');
  });

  it('o Bunny mede 12 s: recusado com o motivo e o vídeo sai do Bunny; 11 s (arredondamento do Bunny) passa', async () => {
    const longo = await videoConvertido({ ...VERTICAL_PRONTO, length: 12 }, { ...BOM, duracao: undefined });
    const doc = await ler(longo);
    expect(doc.estado).toBe('recusado');
    expect(doc.motivo).toMatch(/12 s; o limite é 10 s/);
    expect(apagadosDoBunny).toEqual([longo]);

    const arredondado = await videoConvertido({ ...VERTICAL_PRONTO, length: 11 });
    expect((await ler(arredondado)).estado).toBe('pronto');
  });

  // Decisão do Fellipe (13/12/2026): MANTER 11 s depois da conversão. O Bunny
  // dá a duração em segundos inteiros; se um dia vier com casas, 11,01 já passa do limite.
  it('decisão 13/12: depois da conversão, 11 s é o limite exato: 11 passa, 11,01 e 12 são recusados', async () => {
    const onze = await videoConvertido({ ...VERTICAL_PRONTO, length: 11 }, { ...BOM, duracao: undefined });
    expect((await ler(onze)).estado).toBe('pronto');
    const acima = await videoConvertido({ ...VERTICAL_PRONTO, length: 11.01 }, { ...BOM, duracao: undefined });
    expect((await ler(acima)).estado).toBe('recusado');
    const doze = await videoConvertido({ ...VERTICAL_PRONTO, length: 12 }, { ...BOM, duracao: undefined });
    expect((await ler(doze)).estado).toBe('recusado');
    expect(apagadosDoBunny).toEqual([acima, doze]);
  });

  it('o Bunny mede horizontal: recusado; vídeo de celular gravado deitado com rotação de 90° é vertical e passa', async () => {
    const horizontal = await videoConvertido({ ...VERTICAL_PRONTO, width: 1920, height: 1080 }, { tamanho: 5 * MB, tipo: 'video/x-matroska', nome: 'sem-medidas.mkv' });
    expect(await ler(horizontal)).toMatchObject({ estado: 'recusado' });
    expect((await ler(horizontal)).motivo).toMatch(/horizontal \(1920x1080\)/);
    expect(apagadosDoBunny).toContain(horizontal);

    for (const rotation of [90, -90, 270]) {
      const deitado = await videoConvertido({ ...VERTICAL_PRONTO, width: 1920, height: 1080, rotation });
      expect(await ler(deitado)).toMatchObject({ estado: 'pronto', medido: { largura: 1080, altura: 1920 } });
    }
  });

  it('falha na conversão (status 5) e no envio (status 6): erro com o motivo e o vídeo sai do Bunny', async () => {
    const conversao = await videoConvertido({ status: 5 });
    expect(await ler(conversao)).toMatchObject({ estado: 'erro' });
    expect((await ler(conversao)).motivo).toMatch(/conversão do vídeo falhou/);
    const envio = await videoConvertido({ status: 6 });
    expect((await ler(envio)).motivo).toMatch(/envio do arquivo ao Bunny falhou/);
    expect(apagadosDoBunny).toEqual([conversao, envio]);
  });

  it('a decisão é pela consulta ao vídeo, não pelo número do webhook: "uma resolução pronta" (4) com o vídeo ainda convertendo não é pronto', async () => {
    const r = await pedir();
    const id = r.body.videoId;
    noBunny.set(id, { status: 3, encodeProgress: 40 });
    await webhook(id, 4); // webhook 4 = "Resolution finished"
    expect((await ler(id)).estado).toBe('processando');
    noBunny.set(id, { ...VERTICAL_PRONTO });
    await webhook(id, 3); // webhook 3 = "Finished"
    expect((await ler(id)).estado).toBe('pronto');
    expect(consultas.filter(c => c === id)).toHaveLength(2);
  });

  it('aviso que chega fora de ordem não desfaz o pronto (nem o recusado)', async () => {
    const id = await videoConvertido();
    noBunny.set(id, { status: 3 });
    await webhook(id, 2);
    expect((await ler(id)).estado).toBe('pronto');

    const recusado = await videoConvertido({ ...VERTICAL_PRONTO, length: 30 });
    noBunny.set(recusado, { ...VERTICAL_PRONTO });
    await webhook(recusado, 3);
    expect((await ler(recusado)).estado).toBe('recusado');
  });

  it('Bunny fora do ar na consulta: o webhook responde 200, o vídeo segue convertendo e a próxima consulta resolve', async () => {
    const r = await pedir();
    const id = r.body.videoId;
    bunnyForaDoAr = true;
    const w = await webhook(id, 3);
    expect(w.status).toBe(200);
    expect((await ler(id)).estado).toBe('enviando');
    bunnyForaDoAr = false;
    noBunny.set(id, { ...VERTICAL_PRONTO });
    await AnuncioVideo.updateOne({ videoId: id }, { $set: { consultadoEm: new Date(Date.now() - 60000) } });
    const estado = await request(app).get(`/api/admin/ads/videos/${id}`).set(admin());
    expect(estado.status).toBe(200);
    expect(estado.body).toMatchObject({ estado: 'pronto', pronto: true, duracao: 10, largura: 1080, altura: 1920 });
    expect(estado.body.video_url).toContain(`https://${CDN}/${id}/play_720p.mp4?token=`);
  });

  it('o aviso de vídeo de ANÚNCIO nunca mexe em episódio (nem publica, nem avisa)', async () => {
    const push = vi.spyOn(notificationService, 'notifyEpisodePublished').mockResolvedValue(undefined);
    const recalculo = vi.spyOn(recommendationService, 'dispararRecalculo').mockImplementation(() => {});
    const r = await pedir();
    const id = r.body.videoId;
    const serie = await Series.create({ title: `Obra ${Date.now()}`, genre: 'x', content_type: 'vcine', isPublished: true });
    // Episódio do admin com o MESMO id no Bunny (não acontece de verdade): mesmo assim não é tocado.
    const ep = await Episode.create({ seriesId: serie._id, title: 'Ep', episode_number: 1, status: 'processing', bunnyVideoId: id });
    noBunny.set(id, { ...VERTICAL_PRONTO });
    expect((await webhook(id, 3)).status).toBe(200);
    expect((await webhook(id, 4)).status).toBe(200);
    const depois = await Episode.findById(ep._id).lean();
    expect(depois.status).toBe('processing');
    expect(depois.video_url).toBeUndefined();
    expect(push).not.toHaveBeenCalled();
    expect(recalculo).not.toHaveBeenCalled();
    expect((await ler(id)).estado).toBe('pronto');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe('cadastro do anúncio com vídeo', () => {
  const criar = (body) => request(app).post('/api/admin/ads').set(admin()).send(body);

  it('anúncio só com vídeo (sem imagem) é aceito; sem imagem e sem vídeo é 400 com o motivo; título vazio é 400', async () => {
    const id = await videoConvertido();
    const r = await criar({ title: 'Só vídeo', video_id: id });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ title: 'Só vídeo', video_id: id });
    expect(r.body.image_url).toBeUndefined();

    const nada = await criar({ title: 'Nada' });
    expect(nada.status).toBe(400);
    expect(nada.body.error).toBe('Envie a imagem do anúncio ou um vídeo.');
    expect((await criar({ title: '   ', image_url: 'https://x.test/a.png' })).status).toBe(400);
  });

  it('o que o formulário do painel manda de verdade (imagem e endereço vazios): salva só com o vídeo, na criação e na edição', async () => {
    const id = await videoConvertido();
    const r = await criar({ title: 'Do formulário', image_url: '', video_url: '', video_id: id, link_url: '', advertiser: '', tipo: 'terceiro' });
    expect(r.status).toBe(201);
    expect(r.body.image_url).toBeUndefined();
    expect(r.body.video_url).toBeUndefined();

    const comImagem = (await criar({ title: 'Tinha imagem', image_url: 'https://x.test/a.png', video_url: '', link_url: '', advertiser: '', tipo: 'terceiro' })).body;
    const outro = await videoConvertido();
    const put = await request(app).put(`/api/admin/ads/${comImagem._id}`).set(admin()).send({ title: 'Tinha imagem', image_url: '', video_url: '', video_id: outro, link_url: '', advertiser: '', tipo: 'terceiro' });
    expect(put.status).toBe(200);
    expect(put.body.video_id).toBe(outro);
    const semNada = await request(app).put(`/api/admin/ads/${comImagem._id}`).set(admin()).send({ image_url: '', video_id: null });
    expect(semNada.status).toBe(400);
  });

  it('pode salvar enquanto o vídeo converte; vídeo recusado, com erro ou desconhecido volta 400 com o motivo', async () => {
    const r = await pedir();
    expect((await criar({ title: 'Convertendo', video_id: r.body.videoId })).status).toBe(201);

    const recusado = await videoConvertido({ ...VERTICAL_PRONTO, length: 20 });
    const comRecusado = await criar({ title: 'X', image_url: 'https://x.test/a.png', video_id: recusado });
    expect(comRecusado.status).toBe(400);
    expect(comRecusado.body.error).toMatch(/20 s; o limite é 10 s/);

    const comErro = await criar({ title: 'X', video_id: await videoConvertido({ status: 5 }) });
    expect(comErro.status).toBe(400);
    expect(comErro.body.error).toMatch(/conversão do vídeo falhou/);

    const desconhecido = await criar({ title: 'X', video_id: 'nao-existe' });
    expect(desconhecido.status).toBe(400);
    expect((await criar({ title: 'X', video_id: { $ne: null } })).status).toBe(400);
  });

  it('o vídeo enviado substitui o endereço antigo digitado', async () => {
    const id = await videoConvertido();
    const r = await criar({ title: 'Troca', image_url: 'https://x.test/a.png', video_url: 'https://x.test/antigo.mp4', video_id: id });
    expect(r.body.video_url).toBeUndefined();
    const antigo = await criar({ title: 'Antigo', image_url: 'https://x.test/b.png', video_url: 'https://x.test/antigo.mp4' });
    const put = await request(app).put(`/api/admin/ads/${antigo.body._id}`).set(admin()).send({ video_id: await videoConvertido() });
    expect(put.status).toBe(200);
    expect(put.body.video_url).toBeUndefined();
  });

  it('trocar o vídeo apaga o antigo do Bunny; tirar o vídeo de anúncio sem imagem é 400; com imagem, tirar apaga o vídeo', async () => {
    const primeiro = await videoConvertido();
    const ad = (await criar({ title: 'Troca de vídeo', video_id: primeiro })).body;
    const segundo = await videoConvertido();
    const troca = await request(app).put(`/api/admin/ads/${ad._id}`).set(admin()).send({ video_id: segundo });
    expect(troca.status).toBe(200);
    expect(troca.body.video_id).toBe(segundo);
    expect(apagadosDoBunny).toEqual([primeiro]);
    expect(await ler(primeiro)).toBeNull();

    const semMidia = await request(app).put(`/api/admin/ads/${ad._id}`).set(admin()).send({ video_id: null });
    expect(semMidia.status).toBe(400);
    expect(semMidia.body.error).toBe('Envie a imagem do anúncio ou um vídeo.');
    expect(await ler(segundo)).not.toBeNull();

    const tira = await request(app).put(`/api/admin/ads/${ad._id}`).set(admin()).send({ video_id: null, image_url: 'https://x.test/capa.png' });
    expect(tira.status).toBe(200);
    expect(tira.body.video_id).toBeNull();
    expect(apagadosDoBunny).toEqual([primeiro, segundo]);

    // Ligar e desligar o anúncio não mexe no vídeo.
    const terceiro = await videoConvertido();
    await request(app).put(`/api/admin/ads/${ad._id}`).set(admin()).send({ video_id: terceiro });
    const desliga = await request(app).put(`/api/admin/ads/${ad._id}`).set(admin()).send({ isActive: false });
    expect(desliga.status).toBe(200);
    expect(desliga.body.video_id).toBe(terceiro);
    expect(await ler(terceiro)).not.toBeNull();
  });

  it('excluir o anúncio apaga o vídeo dele do Bunny', async () => {
    const id = await videoConvertido();
    const ad = (await criar({ title: 'Some', video_id: id })).body;
    expect((await request(app).delete(`/api/admin/ads/${ad._id}`).set(admin())).status).toBe(200);
    expect(apagadosDoBunny).toEqual([id]);
    expect(await ler(id)).toBeNull();
  });

  it('vídeo enviado e não salvo: o descarte apaga; vídeo de anúncio salvo não se descarta (409); o não salvo há mais de um dia sai na varredura', async () => {
    const solto = (await pedir()).body.videoId;
    const d = await request(app).delete(`/api/admin/ads/videos/${solto}`).set(admin());
    expect(d.body).toEqual({ descartado: true });
    expect(apagadosDoBunny).toEqual([solto]);

    const salvo = await videoConvertido();
    await criar({ title: 'Salvo', video_id: salvo });
    const recusa = await request(app).delete(`/api/admin/ads/videos/${salvo}`).set(admin());
    expect(recusa.status).toBe(409);
    expect(await ler(salvo)).not.toBeNull();
    expect((await request(app).delete(`/api/admin/ads/videos/${salvo}`).set(usuario())).status).toBe(403);

    const esquecido = (await pedir()).body.videoId;
    const velhoSalvo = await videoConvertido();
    await criar({ title: 'Velho e salvo', video_id: velhoSalvo });
    const ontem = new Date(Date.now() - 25 * 60 * 60 * 1000);
    await AnuncioVideo.collection.updateMany({ videoId: { $in: [esquecido, velhoSalvo] } }, { $set: { createdAt: ontem } });
    await anuncioVideoService.varrerVideos();
    expect(await ler(esquecido)).toBeNull();
    expect(apagadosDoBunny).toContain(esquecido);
    expect(await ler(velhoSalvo)).not.toBeNull();
    expect(apagadosDoBunny).not.toContain(velhoSalvo);
  });

  it('a lista do admin traz o estado do vídeo (e confere com o Bunny o que ainda converte)', async () => {
    const pronto = await videoConvertido();
    const convertendo = (await pedir()).body.videoId;
    await criar({ title: 'Pronto', video_id: pronto });
    await criar({ title: 'Convertendo', image_url: 'https://x.test/c.png', video_id: convertendo });
    await criar({ title: 'Sem vídeo', image_url: 'https://x.test/s.png' });
    noBunny.set(convertendo, { status: 2 });

    const lista = await request(app).get('/api/admin/ads').set(admin());
    expect(lista.status).toBe(200);
    const porTitulo = Object.fromEntries(lista.body.map(a => [a.title, a]));
    expect(porTitulo['Pronto'].video).toMatchObject({ videoId: pronto, estado: 'pronto', duracao: 10 });
    expect(porTitulo['Pronto'].video.video_url).toContain(`/${pronto}/play_720p.mp4?token=`);
    expect(porTitulo['Pronto'].video.capa_url).toContain(`/${pronto}/thumbnail.jpg?token=`);
    expect(porTitulo['Convertendo'].video).toMatchObject({ estado: 'processando', video_url: null });
    expect(porTitulo['Sem vídeo'].video).toBeUndefined();
    expect(consultas).toContain(convertendo);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe('o que o site recebe (GET /api/content/ads)', () => {
  it('anúncio sem vídeo enviado sai EXATAMENTE como antes (inclusive o de vídeo por endereço antigo)', async () => {
    const soImagem = await Ad.create({ title: 'Só imagem', image_url: 'https://x.test/i.png', link_url: 'https://anunciante.test' });
    const antigo = await Ad.create({ title: 'Vídeo antigo', image_url: 'https://x.test/p.png', video_url: 'https://x.test/v.mp4' });
    const crus = JSON.parse(JSON.stringify(await Ad.find({ _id: { $in: [soImagem._id, antigo._id] } }).lean()));
    const r = await request(app).get('/api/content/ads');
    expect(r.status).toBe(200);
    const porId = (lista) => Object.fromEntries(lista.map(a => [String(a._id), a]));
    expect(porId(r.body)).toEqual(porId(crus));
    expect(consultas).toEqual([]);
  });

  // Decisão do Fellipe (13/12/2026): o campo "URL do Vídeo" fica fora do
  // cadastro; o anúncio antigo segue tocando e o admin consegue tirar o endereço.
  it('decisão 13/12: o anúncio antigo segue com o endereço até o admin salvar sem ele; depois sai só com a imagem', async () => {
    const antigo = (await request(app).post('/api/admin/ads').set(admin()).send({ title: 'Antigo', image_url: 'https://x.test/p.png', video_url: 'https://x.test/v.webm' })).body;
    const doSite = async () => (await request(app).get('/api/content/ads')).body.find(a => String(a._id) === String(antigo._id));
    expect((await doSite()).video_url).toBe('https://x.test/v.webm');

    // Salvar sem mexer no vídeo (o formulário manda o endereço de volta) não tira nada.
    const igual = await request(app).put(`/api/admin/ads/${antigo._id}`).set(admin()).send({ title: 'Antigo editado', image_url: 'https://x.test/p.png', video_url: 'https://x.test/v.webm', link_url: '', advertiser: '', tipo: 'terceiro' });
    expect(igual.status).toBe(200);
    expect((await doSite()).video_url).toBe('https://x.test/v.webm');

    const tirado = await request(app).put(`/api/admin/ads/${antigo._id}`).set(admin()).send({ title: 'Antigo editado', image_url: 'https://x.test/p.png', video_url: '', link_url: '', advertiser: '', tipo: 'terceiro' });
    expect(tirado.status).toBe(200);
    const depois = await doSite();
    expect(depois).toMatchObject({ title: 'Antigo editado', image_url: 'https://x.test/p.png' });
    expect(depois.video_url || '').toBe('');
    expect(apagadosDoBunny).toEqual([]);
  });

  it('vídeo pronto: video_url assinada pela conta do episódio (diretório do vídeo, token_path) e capa do Bunny; o endereço antigo não aparece', async () => {
    const id = await videoConvertido();
    await Ad.create({ title: 'Com vídeo', video_id: id, video_url: 'https://x.test/esquecido.mp4' });
    const r = await request(app).get('/api/content/ads');
    expect(r.body).toHaveLength(1);
    const { video_url, capa_url } = r.body[0];
    const u = new URL(video_url);
    expect(u.host).toBe(CDN);
    expect(u.pathname).toBe(`/${id}/play_720p.mp4`);
    expect(u.searchParams.get('token_path')).toBe(`/${id}/`);
    expect(video_url).toContain(`token_path=${encodeURIComponent(`/${id}/`)}`);
    const expira = u.searchParams.get('expires');
    expect(Number(expira)).toBeGreaterThan(Date.now() / 1000 + 3 * 60 * 60);
    expect(u.searchParams.get('token')).toBe(tokenEsperado(CHAVE_TOKEN, `/${id}/`, expira));
    expect(new URL(capa_url).pathname).toBe(`/${id}/thumbnail.jpg`);
    expect(new URL(capa_url).searchParams.get('token')).toBe(u.searchParams.get('token'));
  });

  it('sem a chave do token (desenvolvimento): endereço sem assinatura; sem o CDN: o vídeo não toca e o anúncio só com vídeo não sai', async () => {
    const id = await videoConvertido({ ...VERTICAL_PRONTO, hasMP4Fallback: false });
    await Ad.create({ title: 'HLS', video_id: id });
    delete process.env.BUNNY_TOKEN_KEY;
    let r = await request(app).get('/api/content/ads');
    expect(r.body[0].video_url).toBe(`https://${CDN}/${id}/playlist.m3u8`);
    delete process.env.BUNNY_CDN_HOSTNAME;
    r = await request(app).get('/api/content/ads');
    expect(r.body).toEqual([]);
  });

  it('vídeo ainda convertendo ou recusado não toca: com imagem o anúncio sai só com a imagem; sem imagem não sai', async () => {
    const convertendo = (await pedir()).body.videoId;
    const recusado = await videoConvertido({ ...VERTICAL_PRONTO, width: 1920, height: 1080 });
    await Ad.create({ title: 'Imagem e vídeo convertendo', image_url: 'https://x.test/a.png', video_id: convertendo });
    await Ad.create({ title: 'Só vídeo convertendo', video_id: convertendo });
    await Ad.create({ title: 'Imagem e vídeo recusado', image_url: 'https://x.test/b.png', video_id: recusado });
    const r = await request(app).get('/api/content/ads');
    expect(r.body.map(a => a.title).sort()).toEqual(['Imagem e vídeo convertendo', 'Imagem e vídeo recusado']);
    for (const a of r.body) {
      expect(a.video_url).toBeUndefined();
      expect(a.image_url).toBeTruthy();
    }
    expect(consultas.filter(c => c === convertendo)).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Revisão de 13/12/2026: defeitos achados por um revisor separado, cada um com
// o teste que falha sem o conserto (provado numa cópia no scratchpad).
describe('revisão: a troca de vídeo não deixa o anúncio sem vídeo', () => {
  const criar = (body) => request(app).post('/api/admin/ads').set(admin()).send(body);
  const editar = (id, body) => request(app).put(`/api/admin/ads/${id}`).set(admin()).send(body);

  it('anúncio tocando um vídeo: trocar por outro ainda convertendo é 409 e nada muda; com o novo pronto, a troca salva e o antigo sai', async () => {
    const primeiro = await videoConvertido();
    const ad = (await criar({ title: 'Toca', video_id: primeiro })).body;
    const segundo = (await pedir()).body.videoId;
    noBunny.set(segundo, { status: 3 });

    const cedo = await editar(ad._id, { video_id: segundo });
    expect(cedo.status).toBe(409);
    expect(cedo.body.error).toMatch(/ainda está convertendo/);
    expect((await Ad.findById(ad._id).lean()).video_id).toBe(primeiro);
    expect(await ler(primeiro)).toMatchObject({ estado: 'pronto' });
    expect(apagadosDoBunny).toEqual([]);
    const site = await request(app).get('/api/content/ads');
    expect(site.body[0].video_url).toContain(`/${primeiro}/play_720p.mp4`);

    // O novo foi recusado: o anúncio nunca perdeu o primeiro.
    noBunny.set(segundo, { ...VERTICAL_PRONTO, length: 14 });
    await webhook(segundo, 3);
    expect((await ler(segundo)).estado).toBe('recusado');
    expect((await editar(ad._id, { video_id: segundo })).status).toBe(400);
    expect((await Ad.findById(ad._id).lean()).video_id).toBe(primeiro);
    expect(await ler(primeiro)).toMatchObject({ estado: 'pronto' });

    // Um terceiro, pronto: agora a troca salva e o primeiro sai.
    const terceiro = await videoConvertido();
    const troca = await editar(ad._id, { video_id: terceiro });
    expect(troca.status).toBe(200);
    expect(apagadosDoBunny).toContain(primeiro);
    expect(await ler(primeiro)).toBeNull();
  });

  it('o endereço antigo digitado também conta como vídeo que toca; anúncio cujo vídeo ainda converte ou falhou troca sem esperar', async () => {
    const antigo = (await criar({ title: 'Antigo', image_url: 'https://x.test/a.png', video_url: 'https://x.test/antigo.mp4' })).body;
    const convertendo = (await pedir()).body.videoId;
    const r = await editar(antigo._id, { video_id: convertendo });
    expect(r.status).toBe(409);
    expect((await Ad.findById(antigo._id).lean()).video_url).toBe('https://x.test/antigo.mp4');

    // O vídeo salvo ainda não toca (convertendo): não há o que perder.
    const v1 = (await pedir()).body.videoId;
    const ad = (await criar({ title: 'Convertendo', image_url: 'https://x.test/b.png', video_id: v1 })).body;
    const v2 = (await pedir()).body.videoId;
    expect((await editar(ad._id, { video_id: v2 })).status).toBe(200);
    // O salvo foi recusado: também troca sem esperar.
    const recusado = await videoConvertido({ ...VERTICAL_PRONTO, width: 1920, height: 1080 });
    const comRecusado = await Ad.create({ title: 'Recusado', image_url: 'https://x.test/c.png', video_id: recusado });
    const v3 = (await pedir()).body.videoId;
    expect((await editar(comRecusado._id, { video_id: v3 })).status).toBe(200);
  });
});

describe('revisão: o Bunny que falha ao apagar não deixa vídeo perdido', () => {
  it('descartar, excluir o anúncio e recusar com o Bunny falhando: o registro fica, e a varredura apaga quando o Bunny volta', async () => {
    const solto = (await pedir()).body.videoId;
    const doAnuncio = await videoConvertido();
    const ad = (await request(app).post('/api/admin/ads').set(admin()).send({ title: 'Some', video_id: doAnuncio })).body;
    apagarFalha = true;

    const d = await request(app).delete(`/api/admin/ads/videos/${solto}`).set(admin());
    expect(d.status).toBe(502);
    expect(await ler(solto)).not.toBeNull();

    expect((await request(app).delete(`/api/admin/ads/${ad._id}`).set(admin())).status).toBe(200);
    expect(await ler(doAnuncio)).not.toBeNull();

    const recusado = await videoConvertido({ ...VERTICAL_PRONTO, length: 30 });
    expect(await ler(recusado)).toMatchObject({ estado: 'recusado', foraDoBunny: false });
    expect(noBunny.has(recusado)).toBe(true);

    apagarFalha = false;
    const ontem = new Date(Date.now() - 25 * 60 * 60 * 1000);
    await AnuncioVideo.collection.updateMany({ videoId: { $in: [solto, doAnuncio] } }, { $set: { createdAt: ontem } });
    await anuncioVideoService.varrerVideos();
    for (const id of [solto, doAnuncio, recusado]) expect(noBunny.has(id)).toBe(false);
    expect(await ler(solto)).toBeNull();
    expect(await ler(doAnuncio)).toBeNull();
    // O recusado fica registrado (o motivo aparece na tela), já fora do Bunny.
    expect(await ler(recusado)).toMatchObject({ estado: 'recusado', foraDoBunny: true });
  });

  it('a limpeza acha o órfão mesmo com 20 ou mais vídeos antigos em uso', async () => {
    for (let i = 0; i < 21; i++) {
      const v = (await pedir()).body.videoId;
      await Ad.create({ title: `Em uso ${i}`, image_url: 'https://x.test/a.png', video_id: v });
    }
    const orfao = (await pedir()).body.videoId;
    await AnuncioVideo.collection.updateMany({}, { $set: { createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) } });
    await anuncioVideoService.limparOrfaos();
    expect(await ler(orfao)).toBeNull();
    expect(apagadosDoBunny).toEqual([orfao]);
    expect(await AnuncioVideo.countDocuments()).toBe(21);
  });

  it('a gravação do pedido falha depois de o vídeo existir no Bunny: o vídeo vazio sai de lá', async () => {
    vi.spyOn(AnuncioVideo, 'create').mockRejectedValueOnce(new Error('Mongo fora do ar'));
    const r = await pedir();
    expect(r.status).toBe(500);
    expect(criados).toHaveLength(1);
    expect(apagadosDoBunny).toHaveLength(1);
    expect(noBunny.size).toBe(0);
  });
});

describe('revisão: o vídeo que ninguém mediu não vira pronto', () => {
  it('nem a tela nem o Bunny mediram: recusado com o motivo e sai do Bunny; com a medida da tela, fica pronto', async () => {
    const semMedida = { ...VERTICAL_PRONTO, length: 0, width: 0, height: 0 };
    const nada = await videoConvertido(semMedida, { tamanho: 5 * MB, tipo: 'video/x-matroska', nome: 'nao-le.mkv' });
    expect(await ler(nada)).toMatchObject({ estado: 'recusado' });
    expect((await ler(nada)).motivo).toMatch(/Não deu para conferir a duração e a proporção do vídeo/);
    expect(apagadosDoBunny).toContain(nada);

    const semDuracao = await videoConvertido({ ...VERTICAL_PRONTO, length: 0 }, { tamanho: 5 * MB, tipo: 'video/webm', nome: 'sem-duracao.webm', largura: 1080, altura: 1920 });
    expect(await ler(semDuracao)).toMatchObject({ estado: 'recusado' });
    expect((await ler(semDuracao)).motivo).toMatch(/Não deu para conferir a duração do vídeo/);

    // A tela leu 9,8 s e 1080x1920 antes do envio (BOM): essa conferência vale.
    const comTela = await videoConvertido(semMedida);
    expect((await ler(comTela)).estado).toBe('pronto');
  });
});

describe('revisão: a varredura periódica', () => {
  it('vídeo salvo convertendo cujo aviso do Bunny se perdeu: a varredura confere e o anúncio passa a tocar no site', async () => {
    const id = (await pedir()).body.videoId;
    await request(app).post('/api/admin/ads').set(admin()).send({ title: 'Sem aviso', video_id: id });
    noBunny.set(id, { ...VERTICAL_PRONTO });
    expect((await request(app).get('/api/content/ads')).body).toEqual([]);

    await anuncioVideoService.varrerVideos(Date.now() + 3 * 60 * 1000);
    expect((await ler(id)).estado).toBe('pronto');
    const site = await request(app).get('/api/content/ads');
    expect(site.body[0].video_url).toContain(`/${id}/play_720p.mp4`);
  });

  it('o servidor liga a varredura na subida (guarda estática do server.js); em teste ela não liga timer', () => {
    const fonte = require('fs').readFileSync(require('path').join(__dirname, '../../server.js'), 'utf8');
    expect(fonte).toContain("require('./services/anuncioVideoService').iniciarVarreduraDosVideos();");
    expect(() => anuncioVideoService.iniciarVarreduraDosVideos()).not.toThrow();
  });

  it('vídeo que acabou de ser pedido ou que a tela consultou agora não é conferido de novo', async () => {
    const recente = (await pedir()).body.videoId;
    await anuncioVideoService.varrerVideos();
    expect(consultas).toEqual([]);
    const consultado = (await pedir()).body.videoId;
    await AnuncioVideo.updateOne({ videoId: consultado }, { $set: { createdAt: new Date(Date.now() - 10 * 60 * 1000), consultadoEm: new Date() } });
    await anuncioVideoService.varrerVideos();
    expect(consultas).toEqual([]);
    expect(recente).not.toBe(consultado);
  });
});

describe('revisão: testes que faltavam', () => {
  const criar = (body) => request(app).post('/api/admin/ads').set(admin()).send(body);
  const editar = (id, body) => request(app).put(`/api/admin/ads/${id}`).set(admin()).send(body);

  it('a consulta do estado do vídeo também é só do admin: sem login 401, conta comum 403, e o Bunny não é consultado', async () => {
    const id = (await pedir()).body.videoId;
    expect((await request(app).get(`/api/admin/ads/videos/${id}`)).status).toBe(401);
    expect((await request(app).get(`/api/admin/ads/videos/${id}`).set(usuario())).status).toBe(403);
    expect(consultas).toEqual([]);
  });

  it('a edição também não aceita vídeo recusado, com erro ou desconhecido (400 com o motivo)', async () => {
    const ad = (await criar({ title: 'Edição', image_url: 'https://x.test/a.png' })).body;
    const recusado = await videoConvertido({ ...VERTICAL_PRONTO, length: 20 });
    let r = await editar(ad._id, { video_id: recusado });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/20 s; o limite é 10 s/);
    r = await editar(ad._id, { video_id: await videoConvertido({ status: 5 }) });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/conversão do vídeo falhou/);
    expect((await editar(ad._id, { video_id: 'nao-existe' })).status).toBe(400);
    expect((await Ad.findById(ad._id).lean()).video_id).toBeNull();
  });

  it('vídeo usado por dois anúncios: trocar ou excluir um deles não apaga o vídeo do outro', async () => {
    const comum = await videoConvertido();
    const a = (await criar({ title: 'A', video_id: comum })).body;
    const b = (await criar({ title: 'B', video_id: comum })).body;
    const outro = await videoConvertido();
    expect((await editar(a._id, { video_id: outro })).status).toBe(200);
    expect(apagadosDoBunny).toEqual([]);
    expect(await ler(comum)).not.toBeNull();

    const c = (await criar({ title: 'C', video_id: outro })).body;
    expect((await request(app).delete(`/api/admin/ads/${a._id}`).set(admin())).status).toBe(200);
    expect(apagadosDoBunny).toEqual([]);
    expect(await ler(outro)).not.toBeNull();

    expect((await request(app).delete(`/api/admin/ads/${b._id}`).set(admin())).status).toBe(200);
    expect(apagadosDoBunny).toEqual([comum]);
    expect(c.video_id).toBe(outro);
  });

  it('o estado final não volta atrás nem por uma consulta direta ao Bunny (dois avisos ao mesmo tempo)', async () => {
    const id = await videoConvertido();
    noBunny.set(id, { status: 3 });
    await anuncioVideoService.atualizarPeloBunny(id);
    expect((await ler(id)).estado).toBe('pronto');
    const recusado = await videoConvertido({ ...VERTICAL_PRONTO, length: 30 });
    noBunny.set(recusado, { ...VERTICAL_PRONTO });
    await anuncioVideoService.atualizarPeloBunny(recusado);
    expect((await ler(recusado)).estado).toBe('recusado');
  });

  it('a tela pergunta a cada poucos segundos, mas o servidor consulta o Bunny no máximo uma vez nesse intervalo', async () => {
    const id = (await pedir()).body.videoId;
    noBunny.set(id, { status: 3 });
    await request(app).get(`/api/admin/ads/videos/${id}`).set(admin());
    await request(app).get(`/api/admin/ads/videos/${id}`).set(admin());
    await request(app).get('/api/admin/ads').set(admin());
    expect(consultas.filter(c => c === id)).toHaveLength(1);
  });

  it('a consulta manual do admin (GET /api/bunny/video-status) com vídeo de anúncio não mexe em episódio', async () => {
    const id = (await pedir()).body.videoId;
    const serie = await Series.create({ title: `Obra ${Date.now()}`, genre: 'x', content_type: 'vcine', isPublished: true });
    const ep = await Episode.create({ seriesId: serie._id, title: 'Ep', episode_number: 1, status: 'processing', bunnyVideoId: id });
    noBunny.set(id, { ...VERTICAL_PRONTO });
    const pedidos = [];
    global.fetch = async (url) => { pedidos.push(String(url)); return { ok: true, status: 200, json: async () => ({ status: 4 }) }; };
    const r = await request(app).get(`/api/bunny/video-status/${id}`).set(admin());
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ videoDeAnuncio: true, anuncio: { videoId: id, estado: 'pronto' } });
    const depois = await Episode.findById(ep._id).lean();
    expect(depois.status).toBe('processing');
    expect(depois.video_url).toBeUndefined();
    expect(pedidos).toEqual([`https://video.bunnycdn.com/library/${BIBLIOTECA}/videos/${id}`]);
  });
});

describe('revisão: o cliente do Bunny Stream de verdade (utils/bunnyStream, com fetch falso)', () => {
  const resposta = (status, corpo) => ({ ok: status >= 200 && status < 300, status, json: async () => corpo });

  it('getVideo lê os campos do JSON do Bunny; 404 é null; outro erro lança; deleteVideo aceita 404; createVideo devolve o guid', async () => {
    bunnyStream.__setClientForTests(null);
    const pedidos = [];
    let proxima = resposta(200, {
      guid: 'g1', title: 'Anúncio', status: 4, length: 10, width: 1920, height: 1080, rotation: 90,
      availableResolutions: '240p,360p,480p,720p', hasMP4Fallback: true, thumbnailFileName: 'thumbnail.jpg',
      storageSize: 123456, encodeProgress: 100,
    });
    bunnyStream.__setFetchForTests(async (url, opcoes) => { pedidos.push({ url, metodo: opcoes.method, chave: opcoes.headers.AccessKey, corpo: opcoes.body }); return proxima; });

    expect(await bunnyStream.getVideo('g1')).toEqual({
      status: 4, length: 10, width: 1920, height: 1080, rotation: 90,
      availableResolutions: '240p,360p,480p,720p', hasMP4Fallback: true, thumbnailFileName: 'thumbnail.jpg',
    });
    expect(pedidos[0]).toMatchObject({ url: `https://video.bunnycdn.com/library/${BIBLIOTECA}/videos/g1`, metodo: 'GET', chave: CHAVE });

    proxima = resposta(404, {});
    expect(await bunnyStream.getVideo('g1')).toBeNull();
    proxima = resposta(500, {});
    await expect(bunnyStream.getVideo('g1')).rejects.toThrow(/500/);

    proxima = resposta(404, {});
    await expect(bunnyStream.deleteVideo('g1')).resolves.toBeUndefined();
    proxima = resposta(503, {});
    await expect(bunnyStream.deleteVideo('g1')).rejects.toThrow(/503/);

    proxima = resposta(200, { guid: 'novo-guid' });
    expect(await bunnyStream.createVideo('Anúncio - promo.mp4')).toBe('novo-guid');
    expect(pedidos.at(-1)).toMatchObject({ metodo: 'POST', corpo: JSON.stringify({ title: 'Anúncio - promo.mp4' }) });
  });

  it('Bunny que não responde: a chamada desiste no prazo (antes, esperava até 5 minutos e prendia a lista de anúncios do admin)', async () => {
    bunnyStream.__setClientForTests(null);
    // Como o fetch de verdade: só desiste se o pedido levar um sinal de cancelamento.
    bunnyStream.__setFetchForTests((url, opcoes) => new Promise((_, rejeitar) => {
      opcoes?.signal?.addEventListener('abort', () => rejeitar(opcoes.signal.reason));
    }), { prazoMs: 50 });
    const resultado = await Promise.race([
      bunnyStream.getVideo('lento').then(() => 'respondeu', e => e),
      new Promise(r => setTimeout(() => r('sem prazo'), 1500)),
    ]);
    expect(resultado).toBeInstanceOf(Error);
    expect(resultado.message).toMatch(/Bunny Stream não respondeu em 1 s/);
    expect(bunnyStream.PRAZO_PADRAO_MS).toBeLessThan(60000);
  });
});
