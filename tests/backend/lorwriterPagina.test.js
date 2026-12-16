/**
 * O Lorwriter compilado (npm run build:lorflux, no repositório dele) servido em
 * /lorwriter/ pelo server.js: endereço interno abre o index DELE, nunca o da
 * Lorflux (que abriria a Lorflux dentro dela mesma), com a CSP do site.
 */
const fs = require('fs'), os = require('os'), path = require('path');
const request = require('supertest');
const db = require('../helpers/db');
let app, dir;
beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lw-'));
  process.env.LORWRITER_DIST = dir;
  await db.connect();
  app = require('../../server');
});
afterAll(async () => { delete process.env.LORWRITER_DIST; fs.rmSync(dir, { recursive: true, force: true }); await db.closeDatabase(); });

it('sem o build instalado responde 503, sem cair na página da Lorflux', async () => {
  const r = await request(app).get('/lorwriter/');
  expect(r.status).toBe(503);
  expect(r.text).not.toContain('<html');
});
it('serve o index em qualquer endereço interno, sem cache, com a CSP; arquivo que falta é 404', async () => {
  fs.mkdirSync(path.join(dir, 'assets'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<html>LORWRITER</html>');
  fs.writeFileSync(path.join(dir, 'assets/a.js'), '1');
  for (const u of ['/lorwriter', '/lorwriter/', '/lorwriter/editor/abc']) {
    const r = await request(app).get(u).redirects(1);
    expect(r.text, u).toContain('LORWRITER');
    expect(r.headers['cache-control'], u).toContain('no-cache');
    expect(r.headers['content-security-policy']).toContain("frame-ancestors 'self'");
  }
  const js = await request(app).get('/lorwriter/assets/a.js');
  expect(js.status).toBe(200);
  expect(js.headers['cache-control']).toContain('immutable');
  expect((await request(app).get('/lorwriter/assets/velho.js')).status).toBe(404);
});
