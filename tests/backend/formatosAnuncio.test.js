/**
 * Formatos dos anúncios (projeto 805228 da 99, opção 2): Banner de Feed ou
 * Tela Cheia escolhido no cadastro; os anúncios que já existem classificados
 * sozinhos pela proporção da imagem.
 *
 * GARANTE: o cadastro grava e edita o formato, recusa valor estranho e banner
 * com vídeo; a lista pública leva o formato ao site; a classificação acerta os
 * dois anúncios reais do cliente (800x1280 e 800x458), respeita o que o admin
 * escolheu, não grava quando a imagem não abre e só mostra em dry-run; a
 * medida sai do arquivo de verdade, com a rotação da câmera.
 * NÃO GARANTE: a tela (tests/frontend/formatosAnuncio.test.tsx).
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const request = require('supertest');
const sharp = require('sharp');
const db = require('../helpers/db');
const auth = require('../helpers/auth');

let app, Ad, AnuncioVideo, servico;
beforeAll(async () => {
  await db.connect();
  app = require('../../server');
  Ad = require('../../models/Ad');
  AnuncioVideo = require('../../models/AnuncioVideo');
  servico = require('../../services/anuncioFormatoService');
  await auth.createUsers(app);
});
afterAll(async () => { await db.closeDatabase(); });
beforeEach(async () => { await Ad.deleteMany({}); await AnuncioVideo.deleteMany({}); });

const admin = () => ({ Authorization: `Bearer ${auth.getToken('admin')}` });
const criar = (b) => request(app).post('/api/admin/ads').set(admin()).send({ title: 'A', image_url: 'https://x.test/a.jpg', ...b });
const editar = (id, b) => request(app).put(`/api/admin/ads/${id}`).set(admin()).send(b);
const videoPronto = () => AnuncioVideo.create({ videoId: 'vid-1', estado: 'pronto', arquivo: 'play_720p.mp4', autorizadoAte: new Date() });

describe('cadastro', () => {
  it('grava os dois formatos, edita, e a lista pública leva o formato ao site', async () => {
    const b = await criar({ formato: 'banner' });
    const t = await criar({ formato: 'tela_cheia' });
    expect([b.status, t.status]).toEqual([201, 201]);
    expect([b.body.formato, t.body.formato]).toEqual(['banner', 'tela_cheia']);
    expect((await editar(b.body._id, { formato: 'tela_cheia' })).body.formato).toBe('tela_cheia');
    const site = (await request(app).get('/api/content/ads')).body;
    expect(site.map(a => a.formato)).toEqual(['tela_cheia', 'tela_cheia']);
  });

  it('formato estranho é 400 na criação e na edição; ligar e desligar não mexe no formato', async () => {
    expect((await criar({ formato: 'popup' })).status).toBe(400);
    expect((await criar({ formato: '' })).status).toBe(400);
    const { body } = await criar({ formato: 'banner' });
    expect((await editar(body._id, { formato: null })).status).toBe(400);
    const r = await editar(body._id, { isActive: false });
    expect(r.body).toMatchObject({ isActive: false, formato: 'banner' });
  });

  it('banner não aceita vídeo, nem enviado nem por endereço, na criação e na edição', async () => {
    await videoPronto();
    expect((await criar({ formato: 'banner', video_id: 'vid-1' })).status).toBe(400);
    expect((await criar({ formato: 'banner', video_url: 'https://x.test/v.mp4' })).status).toBe(400);
    const banner = (await criar({ formato: 'banner' })).body;
    const r = await editar(banner._id, { video_id: 'vid-1' });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/Banner de Feed não toca vídeo/);

    const cheia = (await criar({ formato: 'tela_cheia', video_url: 'https://x.test/v.mp4' })).body;
    expect((await editar(cheia._id, { formato: 'banner' })).status).toBe(400);
    const ok = await editar(cheia._id, { formato: 'banner', video_url: '', video_id: null });
    expect(ok.status).toBe(200);
    expect(ok.body.formato).toBe('banner');
  });
});

describe('classificação dos anúncios que já existem', () => {
  // As medidas dos dois anúncios de teste do cliente, lidas em produção em 15/12/2026.
  const MEDIDAS = { 'https://x.test/vertical.jpg': { largura: 800, altura: 1280 }, 'https://x.test/banner.jpg': { largura: 800, altura: 458 } };
  const medir = async (url) => { if (!MEDIDAS[url]) throw new Error('a imagem respondeu 404'); return MEDIDAS[url]; };
  // Direto na coleção: documento antigo não tem o campo.
  const antigo = async (doc) => (await Ad.collection.insertOne({ isActive: true, tipo: 'terceiro', ...doc })).insertedId;
  const formatoDe = async (id) => (await Ad.findById(id).lean()).formato ?? null;

  it('horizontal vira banner, vertical e com vídeo viram tela cheia; imagem que não abre fica como estava', async () => {
    const v = await antigo({ title: 'Vertical', image_url: 'https://x.test/vertical.jpg', video_url: '' });
    const b = await antigo({ title: 'Banner', image_url: 'https://x.test/banner.jpg', video_url: '' });
    const comVideo = await antigo({ title: 'Vídeo', image_url: 'https://x.test/banner.jpg', video_url: 'https://x.test/v.mp4' });
    const quebrada = await antigo({ title: 'Quebrada', image_url: 'https://x.test/404.jpg' });
    const r = await servico.classificarAnunciosAntigos({ medir });
    expect(r).toHaveLength(4);
    expect(await formatoDe(v)).toBe('tela_cheia');
    expect(await formatoDe(b)).toBe('banner');
    expect(await formatoDe(comVideo)).toBe('tela_cheia');
    expect(await formatoDe(quebrada)).toBeNull();
    expect(r.find(i => i.titulo === 'Quebrada').motivo).toMatch(/404/);
    // De novo: só sobra o que não deu para ler.
    expect((await servico.classificarAnunciosAntigos({ medir })).map(i => i.titulo)).toEqual(['Quebrada']);
  });

  it('nunca troca o formato escolhido pelo admin, nem o escolhido enquanto a imagem era medida', async () => {
    const escolhido = await antigo({ title: 'Escolhido', image_url: 'https://x.test/vertical.jpg', formato: 'banner' });
    const corrida = await antigo({ title: 'Corrida', image_url: 'https://x.test/vertical.jpg' });
    const r = await servico.classificarAnunciosAntigos({
      medir: async (u) => { await Ad.updateOne({ _id: corrida }, { $set: { formato: 'banner' } }); return medir(u); },
    });
    expect(r).toHaveLength(1);
    expect(r[0].gravado).toBe(false);
    expect(await formatoDe(escolhido)).toBe('banner');
    expect(await formatoDe(corrida)).toBe('banner');
  });

  it('dry-run mostra e não grava', async () => {
    const b = await antigo({ title: 'Banner', image_url: 'https://x.test/banner.jpg' });
    const r = await servico.classificarAnunciosAntigos({ medir, dryRun: true });
    expect(r[0]).toMatchObject({ formato: 'banner', gravado: false });
    expect(await formatoDe(b)).toBeNull();
  });

  it('mede o arquivo de verdade pela rede, com a rotação da câmera; 404 e endereço que não é http lançam', async () => {
    const arquivos = {
      '/b.png': await sharp({ create: { width: 802, height: 456, channels: 3, background: 'red' } }).png().toBuffer(),
      // Gravada 400x200 com "girar 90°": aparece 200x400.
      '/girada.jpg': await sharp({ create: { width: 400, height: 200, channels: 3, background: 'red' } }).withMetadata({ orientation: 6 }).jpeg().toBuffer(),
    };
    const srv = http.createServer((req, res) => { const f = arquivos[req.url]; res.statusCode = f ? 200 : 404; res.end(f); });
    await new Promise(ok => srv.listen(0, '127.0.0.1', ok));
    const base = `http://127.0.0.1:${srv.address().port}`;
    try {
      expect(await servico.medirImagem(`${base}/b.png`)).toEqual({ largura: 802, altura: 456 });
      expect(await servico.medirImagem(`${base}/girada.jpg`)).toEqual({ largura: 200, altura: 400 });
      await expect(servico.medirImagem(`${base}/nada.png`)).rejects.toThrow('404');
      await expect(servico.medirImagem('data:image/png;base64,AA')).rejects.toThrow('http');
    } finally {
      await new Promise(ok => srv.close(ok));
    }
  });

  it('o servidor classifica na subida (guarda estática do server.js)', () => {
    const fonte = fs.readFileSync(path.join(__dirname, '../../server.js'), 'utf8');
    expect(fonte).toMatch(/anuncioFormatoService'\)\.classificarNaSubida\(\)/);
  });
});
