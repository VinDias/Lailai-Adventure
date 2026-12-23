/**
 * Cartão da coleção nas redes (projeto 806283 da 99).
 *
 * O site é um SPA: o index.html é o mesmo para toda rota e não tem og:image.
 * O WhatsApp, o Instagram, o X e o Facebook não rodam JavaScript, então o card
 * só aparece se o SERVIDOR devolver as tags Open Graph no HTML. Esta rota
 * (GET /colecao/:id, registrada no server.js) lê o index.html que o site serve
 * e troca só o <head>: título, descrição e capa da coleção. O resto do HTML
 * (o bundle do SPA) sai igual, e as outras rotas nem passam por aqui.
 *
 * O index.html vem de frontend-dist ANTES de dist, a mesma ordem do
 * express.static e do fallback do server.js: o que está no ar é o frontend-dist,
 * e ler o dist (build antigo) apontaria para arquivos que o site não serve mais.
 *
 * Coleção que não existe devolve o index.html puro, com 200, como toda rota do
 * SPA: o app mostra "coleção não encontrada". Não pode ser 404: o app Android
 * (TWA) sai da tela cheia quando a página aberta responde erro.
 */
const fs = require('fs');
const path = require('path');
const { criarLimiteDoCard } = require('../middlewares/colecaoLimiters');

const IMAGEM_PADRAO = '/icons/icon-512.png';

/** Endereço público do site (absoluto: o crawler das redes não resolve caminho relativo). */
function siteUrl() {
  return (process.env.SITE_URL || 'https://www.lorflux.com').replace(/\/+$/, '');
}

function escapar(texto) {
  return String(texto)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function resumir(texto, max) {
  const t = String(texto || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

// index.html em memória por arquivo, revalidado pelo mtime e pelo tamanho: o
// build novo (assets primeiro, index.html por último) entra sozinho no pedido
// seguinte, e o disco só é lido de novo quando o arquivo mudou.
const cache = new Map();

/** O index.html do que está no ar: frontend-dist primeiro, dist se não houver. */
function lerIndex(raiz) {
  for (const pasta of ['frontend-dist', 'dist']) {
    const arquivo = path.join(raiz, pasta, 'index.html');
    let st;
    try { st = fs.statSync(arquivo); } catch { cache.delete(arquivo); continue; }
    if (!st.isFile()) continue;
    const guardado = cache.get(arquivo);
    if (guardado && guardado.mtimeMs === st.mtimeMs && guardado.size === st.size) return guardado.html;
    const html = fs.readFileSync(arquivo, 'utf8');
    cache.set(arquivo, { mtimeMs: st.mtimeMs, size: st.size, html });
    return html;
  }
  return null;
}

/**
 * Troca título e descrição do <head> e acrescenta as tags do cartão.
 * `colecao`: { _id, title, description, cover_image, criador }.
 */
function injetarMeta(html, colecao) {
  const base = siteUrl();
  const titulo = resumir(colecao.title, 80);
  const descricao = resumir(colecao.description, 200)
    || (colecao.criador ? `Coleção de ${resumir(colecao.criador, 60)} no Lorflux.` : 'Coleção no Lorflux.');
  // ?v=<versão>: endereço novo a cada alteração da coleção (ver versaoDaColecao).
  // O link antigo, sem ?v, segue abrindo a mesma coleção.
  const url = `${base}/colecao/${colecao._id}${colecao.versao ? `?v=${encodeURIComponent(colecao.versao)}` : ''}`;
  const temCapa = typeof colecao.cover_image === 'string' && /^https:\/\//i.test(colecao.cover_image);
  const imagem = temCapa ? colecao.cover_image : `${base}${IMAGEM_PADRAO}`;
  const e = escapar;

  const tags = [
    `<title>${e(titulo)} | Lorflux</title>`,
    `<meta name="description" content="${e(descricao)}" />`,
    `<link rel="canonical" href="${e(url)}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="Lorflux" />`,
    `<meta property="og:locale" content="pt_BR" />`,
    `<meta property="og:url" content="${e(url)}" />`,
    `<meta property="og:title" content="${e(titulo)}" />`,
    `<meta property="og:description" content="${e(descricao)}" />`,
    `<meta property="og:image" content="${e(imagem)}" />`,
    ...(temCapa ? [`<meta property="og:image:width" content="1200" />`, `<meta property="og:image:height" content="630" />`] : []),
    `<meta name="twitter:card" content="${temCapa ? 'summary_large_image' : 'summary'}" />`,
    `<meta name="twitter:title" content="${e(titulo)}" />`,
    `<meta name="twitter:description" content="${e(descricao)}" />`,
    `<meta name="twitter:image" content="${e(imagem)}" />`,
  ].join('\n    ');

  // Só o <head>: tira o título e a descrição genéricos (as novas entram no lugar).
  const semGenericas = html
    .replace(/<title>[\s\S]*?<\/title>/i, '')
    .replace(/<meta\s+name=["']description["'][^>]*>/i, '');
  if (!/<\/head>/i.test(semGenericas)) return html;
  // Função (e não string) no replace: o texto da coleção pode ter "$&" e afins.
  return semGenericas.replace(/<\/head>/i, () => `    ${tags}\n</head>`);
}

/** Registra GET /colecao/:id no app. `raiz` = a pasta do projeto (onde ficam frontend-dist e dist). */
function registrar(app, raiz) {
  const servir = (res, html) => { res.set('Cache-Control', 'no-cache'); res.type('html').send(html); };
  // Passou do teto por IP: index.html puro, sem banco, sem 429 (o robô das redes não é barrado).
  const limite = criarLimiteDoCard((req, res, next) => {
    const html = lerIndex(raiz);
    if (html === null) return next();
    servir(res, html);
  });
  app.get('/colecao/:id', limite, async (req, res, next) => {
    try {
      const html = lerIndex(raiz);
      if (html === null) return next();
      const doc = await require('../services/colecaoService').cardDaColecao(req.params.id);
      servir(res, doc ? injetarMeta(html, doc) : html);
    } catch (err) {
      next(err);
    }
  });
}

module.exports = { registrar, injetarMeta, lerIndex, escapar, siteUrl };
