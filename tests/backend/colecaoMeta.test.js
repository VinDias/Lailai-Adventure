/**
 * Cartão da coleção nas redes (projeto 806283 da 99): o link /colecao/:id sai
 * do SERVIDOR com as tags Open Graph da coleção (capa e título), para o card do
 * WhatsApp, Instagram, X e Facebook (que não rodam JavaScript) mostrar a coleção.
 *
 * GARANTE:
 *  - a rota da coleção devolve o index.html com og:title, og:image (a capa),
 *    og:url, og:description e twitter:card no <head>, sem tocar no resto do HTML;
 *  - coleção sem capa usa a imagem padrão do site; sem descrição usa o criador;
 *  - título e descrição com aspas, "<script>" e "$&" saem escapados (nada vira tag);
 *  - o index.html vem de frontend-dist ANTES de dist (a ordem do server.js);
 *  - id inexistente ou malformado devolve o index.html puro com 200 (não 404:
 *    o app Android sai da tela cheia quando a página responde erro);
 *  - as outras rotas do SPA seguem iguais, e a rota está registrada ANTES do
 *    express.static no server.js real.
 *  - coleção de dono desativado (ou que não existe mais) não gera card: index puro;
 *  - o index.html fica em memória e só é lido do disco de novo quando o arquivo
 *    muda (mtime/tamanho); o build novo entra no pedido seguinte;
 *  - limite próprio da rota (fora de /api): passou do teto por IP, a rota devolve
 *    o index.html puro com 200 e SEM consultar o banco; nunca 429 (o robô das
 *    redes não é barrado).
 *  - TROCA DE CAPA (relato do Vin, 22/12/2026: o link compartilhado seguia com a capa
 *    antiga): WhatsApp e Facebook guardam o cartão POR ENDEREÇO, então og:url e
 *    canonical levam ?v=<updatedAt> que muda a cada alteração; o link antigo (sem
 *    ?v, ou com ?v velho) segue abrindo a mesma coleção, com a capa nova;
 * NÃO GARANTE: o que cada rede faz com a imagem (cache, recorte): isso só se vê
 * com o link real no ar (docs/deploy-colecoes-2026-12-19/ROTEIRO.md).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const request = require('supertest');
const db = require('../helpers/db');

const INDEX = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
    <meta charset="UTF-8">
    <meta name="description" content="Lorflux - Cinematic Comics. O futuro é aqui.">
    <title>Lorflux - Cinematic Comics</title>
    <link rel="icon" href="/favicon.svg">
</head>
<body>
    <div id="root"></div>
    <script type="module" src="/assets/index-FRONT.js"></script>
</body>
</html>`;

let Colecao, User, raiz, app;

function pagina(pasta, html) {
  fs.mkdirSync(path.join(raiz, pasta), { recursive: true });
  fs.writeFileSync(path.join(raiz, pasta, 'index.html'), html);
}
function meta(html, propriedade) {
  const m = html.match(new RegExp(`<meta (?:property|name)="${propriedade}" content="([^"]*)"`));
  return m ? m[1] : null;
}

beforeAll(async () => {
  await db.connect();
  Colecao = require('../../models/Colecao');
  User = require('../../models/User');
  require('../../server'); // registra os modelos e a conexão; o app de teste abaixo usa só a rota
});
afterAll(async () => { await db.closeDatabase(); });

beforeEach(async () => {
  await Colecao.deleteMany({});
  await User.deleteMany({});
  raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'meta-colecao-'));
  pagina('frontend-dist', INDEX);
  app = express();
  require('../../utils/metaColecao').registrar(app, raiz);
  app.get('*', (req, res) => res.type('html').send(INDEX)); // o fallback do SPA
  delete process.env.SITE_URL;
});
afterEach(() => { fs.rmSync(raiz, { recursive: true, force: true }); });

async function colecao(extra = {}) {
  const dono = await User.create({ email: `d${Date.now()}${Math.random()}@x.test`, passwordHash: 'x', nome: 'Vin Dias', role: 'user' });
  return Colecao.create({ ownerId: dono._id, title: 'Para ler à noite', description: 'Minhas escolhas de domingo', cover_image: 'https://cdn.test/lorflux/colecoes/capa.jpg', ...extra });
}

describe('tags da coleção', () => {
  it('o cartão leva título, capa, link e descrição da coleção', async () => {
    const c = await colecao();
    const r = await request(app).get(`/colecao/${c._id}`);
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toMatch(/text\/html/);
    const h = r.text;
    expect(meta(h, 'og:title')).toBe('Para ler à noite');
    expect(meta(h, 'og:image')).toBe('https://cdn.test/lorflux/colecoes/capa.jpg');
    expect(meta(h, 'og:image:width')).toBe('1200');
    expect(meta(h, 'og:image:height')).toBe('630');
    expect(meta(h, 'og:url')).toBe(`https://www.lorflux.com/colecao/${c._id}?v=${new Date(c.updatedAt).getTime()}`);
    expect(meta(h, 'og:description')).toBe('Minhas escolhas de domingo');
    expect(meta(h, 'og:type')).toBe('website');
    expect(meta(h, 'og:site_name')).toBe('Lorflux');
    expect(meta(h, 'twitter:card')).toBe('summary_large_image');
    expect(meta(h, 'twitter:title')).toBe('Para ler à noite');
    expect(meta(h, 'twitter:image')).toBe('https://cdn.test/lorflux/colecoes/capa.jpg');
    expect(h).toContain('<title>Para ler à noite | Lorflux</title>');
    expect(h).toContain(`<link rel="canonical" href="https://www.lorflux.com/colecao/${c._id}?v=${new Date(c.updatedAt).getTime()}" />`);
  });

  it('troca só o <head>: título e descrição genéricos saem e o resto do HTML fica igual', async () => {
    const c = await colecao();
    const h = (await request(app).get(`/colecao/${c._id}`)).text;
    expect(h).not.toContain('Cinematic Comics');
    expect(h.match(/<title>/g)).toHaveLength(1);
    expect(h.match(/name="description"/g)).toHaveLength(1);
    expect(h).toContain('<script type="module" src="/assets/index-FRONT.js"></script>');
    expect(h).toContain('<div id="root"></div>');
    expect(h).toContain('<link rel="icon" href="/favicon.svg">');
    expect(h).toContain('<meta charset="UTF-8">');
  });

  it('sem capa usa a imagem padrão do site e o cartão pequeno; sem descrição cita o criador', async () => {
    const c = await colecao({ cover_image: '', description: '' });
    const h = (await request(app).get(`/colecao/${c._id}`)).text;
    expect(meta(h, 'og:image')).toBe('https://www.lorflux.com/icons/icon-512.png');
    expect(meta(h, 'og:image:width')).toBeNull();
    expect(meta(h, 'twitter:card')).toBe('summary');
    expect(meta(h, 'og:description')).toBe('Coleção de Vin Dias no Lorflux.');
  });

  it('capa que não é https absoluto não vira og:image', async () => {
    const c = await colecao({ cover_image: '/uploads/capa.jpg' });
    const h = (await request(app).get(`/colecao/${c._id}`)).text;
    expect(meta(h, 'og:image')).toBe('https://www.lorflux.com/icons/icon-512.png');
  });

  it('texto da coleção não vira tag: aspas, <script> e "$&" saem escapados', async () => {
    const c = await colecao({ title: 'A "melhor" <script>alert(1)</script> & cia $& $1', description: '"><img src=x onerror=alert(1)>' });
    const h = (await request(app).get(`/colecao/${c._id}`)).text;
    expect(h).not.toContain('<script>alert');
    expect(h).not.toContain('<img src=x');
    expect(meta(h, 'og:title')).toBe('A &quot;melhor&quot; &lt;script&gt;alert(1)&lt;/script&gt; &amp; cia $&amp; $1');
    expect(h).toContain('<title>A &quot;melhor&quot;');
    expect(meta(h, 'og:description')).toBe('&quot;&gt;&lt;img src=x onerror=alert(1)&gt;');
  });

  it('descrição comprida e com quebras de linha vira uma linha curta', async () => {
    const c = await colecao({ description: `linha um\n\nlinha dois ${'x'.repeat(400)}` });
    const d = meta((await request(app).get(`/colecao/${c._id}`)).text, 'og:description');
    expect(d.startsWith('linha um linha dois xxx')).toBe(true);
    expect(d.length).toBeLessThanOrEqual(200);
    expect(d.endsWith('…')).toBe(true);
  });

  it('o endereço do site vem de SITE_URL quando definido', async () => {
    process.env.SITE_URL = 'https://teste.lorflux.test/';
    const c = await colecao();
    expect(meta((await request(app).get(`/colecao/${c._id}`)).text, 'og:url')).toBe(`https://teste.lorflux.test/colecao/${c._id}?v=${new Date(c.updatedAt).getTime()}`);
  });
});

describe('de onde vem o index.html', () => {
  it('frontend-dist antes de dist (o que o servidor realmente serve)', async () => {
    pagina('dist', INDEX.replace('index-FRONT.js', 'index-DIST-VELHO.js'));
    const c = await colecao();
    const h = (await request(app).get(`/colecao/${c._id}`)).text;
    expect(h).toContain('index-FRONT.js');
    expect(h).not.toContain('index-DIST-VELHO.js');
  });

  it('sem frontend-dist usa o dist', async () => {
    fs.rmSync(path.join(raiz, 'frontend-dist'), { recursive: true });
    pagina('dist', INDEX.replace('index-FRONT.js', 'index-DIST.js'));
    const c = await colecao();
    expect((await request(app).get(`/colecao/${c._id}`)).text).toContain('index-DIST.js');
  });

  it('sem nenhum build a rota passa adiante (o servidor cuida, como cuidava)', async () => {
    fs.rmSync(path.join(raiz, 'frontend-dist'), { recursive: true });
    const c = await colecao();
    const r = await request(app).get(`/colecao/${c._id}`);
    expect(r.text).toBe(INDEX); // caiu no fallback, não nesta rota
  });
});

describe('o resto continua igual', () => {
  it('coleção que não existe ou id malformado: index.html puro, 200', async () => {
    for (const id of ['64b000000000000000000000', 'lixo', '123']) {
      const r = await request(app).get(`/colecao/${id}`);
      expect([id, r.status]).toEqual([id, 200]);
      expect(r.text).toBe(INDEX);
    }
  });

  it('as outras rotas do SPA não são tocadas (sem og:image, mesmo título)', async () => {
    for (const rota of ['/', '/privacidade', '/colecoes', '/colecao', '/colecao/', '/outra/rota']) {
      const r = await request(app).get(rota);
      expect([rota, r.text]).toEqual([rota, INDEX]);
    }
  });
});

describe('no server.js de verdade', () => {
  it('a rota /colecao/:id existe e vem ANTES do express.static (que serve frontend-dist e dist)', () => {
    const real = require('../../server');
    const pilha = real._router.stack;
    const rota = pilha.findIndex(l => l.route && l.route.path === '/colecao/:id');
    // O primeiro express.static montado na raiz do site (os de /uploads e /thumbnails vêm antes e são de outro caminho).
    const primeiroStatic = pilha.findIndex(l => l.name === 'serveStatic' && l.regexp.test('/'));
    expect(rota).toBeGreaterThan(-1);
    expect(primeiroStatic).toBeGreaterThan(-1);
    expect(rota).toBeLessThan(primeiroStatic);
  });
});

describe('coleção de dono desativado', () => {
  it('não gera card (index puro, 200); reativado, o card volta', async () => {
    const c = await colecao();
    await User.updateOne({ _id: c.ownerId }, { isActive: false });
    const r = await request(app).get(`/colecao/${c._id}`);
    expect(r.status).toBe(200);
    expect(r.text).toBe(INDEX);
    await User.updateOne({ _id: c.ownerId }, { isActive: true });
    expect(meta((await request(app).get(`/colecao/${c._id}`)).text, 'og:title')).toBe('Para ler à noite');
  });

  it('dono que não existe mais: index puro', async () => {
    const c = await colecao();
    await User.deleteMany({});
    expect((await request(app).get(`/colecao/${c._id}`)).text).toBe(INDEX);
  });
});

describe('index.html em memória', () => {
  afterEach(() => vi.restoreAllMocks());

  it('vários pedidos leem o disco uma vez só; quando o arquivo muda, o pedido seguinte já traz o novo', async () => {
    const c = await colecao();
    const leitura = vi.spyOn(fs, 'readFileSync');
    const doIndex = () => leitura.mock.calls.filter(([f]) => String(f).endsWith('index.html')).length;
    for (let i = 0; i < 5; i++) expect((await request(app).get(`/colecao/${c._id}`)).status).toBe(200);
    expect(doIndex()).toBe(1);

    pagina('frontend-dist', INDEX.replace('index-FRONT.js', 'index-NOVO-BUILD.js'));
    const r = await request(app).get(`/colecao/${c._id}`);
    expect(r.text).toContain('/assets/index-NOVO-BUILD.js');
    expect(r.text).not.toContain('index-FRONT.js');
    expect(meta(r.text, 'og:title')).toBe('Para ler à noite');
    expect(doIndex()).toBe(2);
  });

  it('sem frontend-dist usa o dist; sem nenhum dos dois passa adiante (404 do servidor)', async () => {
    fs.rmSync(path.join(raiz, 'frontend-dist'), { recursive: true });
    const c = await colecao();
    expect((await request(app).get(`/colecao/${c._id}`)).status).toBe(200); // cai no fallback do app de teste
    pagina('dist', INDEX.replace('index-FRONT.js', 'index-DIST.js'));
    expect((await request(app).get(`/colecao/${c._id}`)).text).toContain('index-DIST.js');
  });
});

describe('limite próprio da rota do card (por IP, fora de /api)', () => {
  beforeEach(() => { process.env.COLECOES_LIMITES = '1'; process.env.COLECOES_LIMITE_TESTE = '3'; });
  afterEach(() => { delete process.env.COLECOES_LIMITES; delete process.env.COLECOES_LIMITE_TESTE; vi.restoreAllMocks(); });

  it('passou do teto: index puro com 200 (nunca 429) e sem consultar o banco; dentro dele, o card sai', async () => {
    const c = await colecao();
    const banco = vi.spyOn(Colecao, 'findById');
    const rs = [];
    for (let i = 0; i < 6; i++) rs.push(await request(app).get(`/colecao/${c._id}`));
    expect(rs.map(r => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(rs.slice(0, 3).every(r => meta(r.text, 'og:title') === 'Para ler à noite')).toBe(true);
    expect(rs.slice(3).every(r => r.text === INDEX)).toBe(true);
    expect(banco).toHaveBeenCalledTimes(3);
  });

  it('o limite é por IP e não afeta as outras rotas do SPA', async () => {
    const c = await colecao();
    for (let i = 0; i < 5; i++) await request(app).get(`/colecao/${c._id}`);
    const outra = await request(app).get('/obra/123');
    expect(outra.status).toBe(200);
    expect(outra.text).toBe(INDEX);
  });

  it('uso normal (teto padrão de 240 por minuto) não aciona o limite: 30 pedidos seguidos todos com card', async () => {
    delete process.env.COLECOES_LIMITE_TESTE;
    const c = await colecao();
    for (let i = 0; i < 30; i++) {
      const r = await request(app).get(`/colecao/${c._id}`);
      expect(meta(r.text, 'og:title')).toBe('Para ler à noite');
    }
  });
});

describe('troca de capa muda o endereço do cartão', () => {
  it('og:url e canonical trazem uma versão nova depois de trocar a capa; o link antigo continua valendo', async () => {
    const c = await colecao();
    const antes = (await request(app).get(`/colecao/${c._id}`)).text;
    const vAntes = meta(antes, 'og:url');
    expect(vAntes).toMatch(/\/colecao\/[0-9a-f]{24}\?v=\d+$/);

    await new Promise(r => setTimeout(r, 15));
    const doc = await Colecao.findById(c._id);
    doc.cover_image = 'https://cdn.test/lorflux/colecoes/capa-nova.jpg';
    await doc.save(); // o que o PUT /api/colecoes/:id faz

    const depois = (await request(app).get(`/colecao/${c._id}`)).text;
    expect(meta(depois, 'og:image')).toBe('https://cdn.test/lorflux/colecoes/capa-nova.jpg');
    expect(meta(depois, 'og:url')).not.toBe(vAntes);
    expect(depois).toContain(`<link rel="canonical" href="${meta(depois, 'og:url')}" />`);

    // o endereço antigo (o já compartilhado) abre a coleção com a capa nova
    const velho = await request(app).get(vAntes.replace('https://www.lorflux.com', ''));
    expect(velho.status).toBe(200);
    expect(meta(velho.text, 'og:image')).toBe('https://cdn.test/lorflux/colecoes/capa-nova.jpg');
    const semV = await request(app).get(`/colecao/${c._id}`);
    expect(meta(semV.text, 'og:image')).toBe('https://cdn.test/lorflux/colecoes/capa-nova.jpg');
  });

  it('a resposta do cartão não fica em cache (no-cache)', async () => {
    const c = await colecao();
    expect((await request(app).get(`/colecao/${c._id}`)).headers['cache-control']).toBe('no-cache');
  });
});
