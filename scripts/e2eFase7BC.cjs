/**
 * Fase 7, frentes B e C: as 11 conferências do roteiro (docs/andamento-fase7-BC-2026-11-30.md)
 * num ambiente inteiramente local, no Chromium do Playwright, com print.
 *
 *   node scripts/e2eFase7BC.cjs <pasta de saída> [passo ...]
 *
 * O que sobe (nada sai para a rede, nada toca a produção):
 *  - MongoDB em memória; servidor da Lorflux (server.js) em localhost:3456, NODE_ENV=test;
 *  - Bunny falso: o envio grava em <saída>/cdn e um servidor estático em localhost:3457 serve
 *    como CDN (sem CORS, de propósito: é o caso real que o player contorna pela API);
 *  - Stripe FALSO: a sessão de checkout é simulada e o webhook é assinado de verdade com
 *    segredo de teste (nenhuma chave real);
 *  - e-mail falso (captura o que seria enviado); a tela pelo Vite em localhost:5173.
 * Sai com 1 se algo não bateu. Prints, relatorio.json e cdn/ ficam na saída.
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');

const raiz = path.resolve(__dirname, '..');
const [saidaArg, ...soPassos] = process.argv.slice(2);
if (!saidaArg) { console.error('Uso: node scripts/e2eFase7BC.cjs <saída> [passo ...]'); process.exit(2); }
const saida = path.resolve(saidaArg);
const dirCdn = path.join(saida, 'cdn');
fs.mkdirSync(dirCdn, { recursive: true });

const PORTA_API = 3456, PORTA_CDN = 3457, PORTA_TELA = 5173;
const TELA = `http://localhost:${PORTA_TELA}`;
const API = `http://localhost:${PORTA_API}/api`;
const CDN = `http://localhost:${PORTA_CDN}`;
const SENHA = 'Senha@12345';
const WEBHOOK_SECRET = 'whsec_local_e2e';

Object.assign(process.env, {
  NODE_ENV: 'test',
  JWT_SECRET: 'e2e-jwt-local', REFRESH_SECRET: 'e2e-refresh-local',
  REDIS_URL: 'redis://localhost:6379',
  FRONTEND_URL: TELA,
  BUNNY_STORAGE_ZONE: 'zona-local-e2e', BUNNY_STORAGE_KEY: 'chave-local-e2e', BUNNY_STORAGE_HOSTNAME: `localhost:${PORTA_CDN}`,
  VITE_API_URL: API,
  STRIPE_SECRET_KEY: 'sk_test_local_e2e_nao_e_chave_real',
  STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
});

function chromiumInstalado() {
  if (process.env.PLAYWRIGHT_CHROMIUM) return process.env.PLAYWRIGHT_CHROMIUM;
  const cache = path.join(os.homedir(), '.cache', 'ms-playwright');
  if (!fs.existsSync(cache)) return undefined;
  for (const d of fs.readdirSync(cache).filter(x => /^chromium-\d+$/.test(x)).sort().reverse()) {
    const exe = path.join(cache, d, 'chrome-linux64', 'chrome');
    if (fs.existsSync(exe)) return exe;
  }
  return undefined;
}

const resultados = [];
let falhasDoPasso = [];
const conferir = (ok, msg) => { if (!ok) { falhasDoPasso.push(msg); console.error('    FALHOU:', msg); } else console.log('    ok:', msg); return ok; };

(async () => {
  const { MongoMemoryServer } = require('mongodb-memory-server');
  const mongod = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongod.getUri();

  const express = require('express');
  const mongoose = require('mongoose');
  const app = require(path.join(raiz, 'server'));
  await new Promise(r => (mongoose.connection.readyState === 1 ? r() : mongoose.connection.once('connected', r)));

  // CDN falso (sem CORS) + página do "checkout" falso
  fs.writeFileSync(path.join(dirCdn, 'checkout-falso.html'), '<!doctype html><title>Checkout simulado</title><h1 id="chk">Stripe Checkout (simulado, modo teste)</h1><p>Cartão 4242 4242 4242 4242</p>');
  const servidores = [app.listen(PORTA_API), express().use(express.static(dirCdn)).listen(PORTA_CDN)];

  const bunny = require(path.join(raiz, 'utils/bunnyStorage'));
  const apagadosNoCdn = [];
  bunny.__setUploaderForTests(async (buffer, caminho) => {
    const destino = path.join(dirCdn, caminho);
    fs.mkdirSync(path.dirname(destino), { recursive: true });
    fs.writeFileSync(destino, buffer);
    return `${CDN}/${caminho}`;
  });
  bunny.__setDeleterForTests(async (caminho) => { apagadosNoCdn.push(caminho); fs.rmSync(path.join(dirCdn, caminho), { force: true }); });

  // O CDN falso é http em localhost; a regra real exige https no host do Bunny. Só para o teste local,
  // reconhece a URL do CDN falso como "nossa" (sem isso nada seria apagado nem servido pela rota da legenda).
  bunny.caminhoDaUrl = (url) => {
    if (typeof url !== 'string' || !url.startsWith(`${CDN}/lorflux/`)) return null;
    return decodeURIComponent(new URL(url).pathname.replace(/^\/+/, ''));
  };

  const emails = [];
  require(path.join(raiz, 'services/emailService')).__setSenderForTests(async (m) => { emails.push(m); return { messageId: 'falso' }; });

  const bilheteSvc = require(path.join(raiz, 'services/bilheteService'));
  const sessoes = [];
  bilheteSvc.__setStripeForTests({ checkout: { sessions: { create: async (args) => {
    const id = `cs_test_falso_${sessoes.length + 1}`;
    sessoes.push({ id, args });
    return { id, url: `${CDN}/checkout-falso.html?sessao=${id}` };
  } } } });

  const bcrypt = require('bcrypt');
  const User = require(path.join(raiz, 'models/User'));
  const Channel = require(path.join(raiz, 'models/Channel'));
  const Series = require(path.join(raiz, 'models/Series'));
  const Episode = require(path.join(raiz, 'models/Episode'));
  const Ad = require(path.join(raiz, 'models/Ad'));
  const BilheteCinema = require(path.join(raiz, 'models/BilheteCinema'));
  const sharp = require('sharp');

  // ── arquivos de teste ──
  const fx = path.join(saida, 'fixtures'); fs.mkdirSync(fx, { recursive: true });
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=360x640:rate=15:duration=30', '-c:v', 'libvpx', '-b:v', '300k', path.join(dirCdn, 'video.webm')]);
  const cue = (n, ini, fim, txt) => `${n}\n${ini} --> ${fim}\n${txt}\n`;
  fs.writeFileSync(path.join(fx, 'pt.srt'), '﻿' + [cue(1, '00:00:00,200', '00:00:25,000', 'LEGENDA EM PORTUGUÊS: olá, Lorflux!')].join('\n').replace(/\n/g, '\r\n'));
  fs.writeFileSync(path.join(fx, 'en.vtt'), 'WEBVTT\n\n00:00:00.200 --> 00:00:25.000\nENGLISH SUBTITLE: hello, Lorflux!\n');
  fs.writeFileSync(path.join(fx, 'pt2.srt'), cue(1, '00:00:00,200', '00:00:25,000', 'LEGENDA PT TROCADA: segunda versão'));
  fs.writeFileSync(path.join(fx, 'zh.srt'), cue(1, '00:00:00,200', '00:00:25,000', '中文字幕：你好，Lorflux！'));
  await sharp({ create: { width: 400, height: 600, channels: 3, background: '#2563eb' } }).png().toFile(path.join(fx, 'capa-en.png'));
  fs.copyFileSync(path.join(fx, 'capa-en.png'), path.join(fx, 'png-disfarcado.srt'));
  await sharp({ create: { width: 400, height: 600, channels: 3, background: '#dc2626' } }).jpeg().toFile(path.join(dirCdn, 'capa-original.jpg'));
  await sharp({ create: { width: 400, height: 600, channels: 3, background: '#16a34a' } }).jpeg().toFile(path.join(fx, 'capa-ep-en.jpg'));

  // ── dados ──
  const hash = await bcrypt.hash(SENHA, 4);
  const mk = (email, nome, role = 'user') => User.create({ email, passwordHash: hash, nome, role, birthDate: new Date('1990-01-01') });
  const admin = await mk('admin-e2e@lorflux.local', 'Admin E2E', 'superadmin');
  const autor = await mk('autor-e2e@lorflux.local', 'Autor E2E');
  const leitorA = await mk('leitor-a@lorflux.local', 'Leitor A');
  const leitorB = await mk('leitor-b@lorflux.local', 'Leitor B');
  const canal = await Channel.create({ ownerId: autor._id, name: 'Canal E2E' });
  const baseSerie = { channelId: canal._id, isPublished: true, genre: 'Drama', description: 'Obra de teste local', content_rating: 'teen', cover_image: `${CDN}/capa-original.jpg` };
  const baseEp = { video_url: `${CDN}/video.webm`, thumbnail: `${CDN}/capa-original.jpg`, status: 'published', publishedAt: new Date() };
  const obra = await Series.create({ ...baseSerie, title: 'Obra Fechada E2E', content_type: 'vcine' });
  const ep1 = await Episode.create({ ...baseEp, seriesId: obra._id, episode_number: 1, title: 'Capitulo Livre 1' });
  const ep2 = await Episode.create({ ...baseEp, seriesId: obra._id, episode_number: 2, title: 'Capitulo Pago 2', isPremium: true });
  const obraAutor = await Series.create({ ...baseSerie, isPublished: false, title: 'Obra do Autor E2E', content_type: 'vcine' });
  const epRasc = await Episode.create({ ...baseEp, status: 'draft', publishedAt: null, seriesId: obraAutor._id, episode_number: 1, title: 'Cap Rascunho' });
  const epAnalise = await Episode.create({ ...baseEp, status: 'draft', publishedAt: null, submittedAt: new Date(), seriesId: obraAutor._id, episode_number: 2, title: 'Cap Em Analise' });
  const epNoAr = await Episode.create({ ...baseEp, seriesId: obraAutor._id, episode_number: 3, title: 'Cap No Ar' });

  // Com E2E_DIST=<pasta do vite build> serve o BUILD de produção (sem o React.StrictMode do modo dev, que
  // monta o efeito duas vezes e atrapalha a tela cheia, que depende de um toque do usuário). Sem ela, usa o Vite.
  let vite;
  if (process.env.E2E_DIST) {
    const dist = path.resolve(process.env.E2E_DIST);
    const web = express().use(express.static(dist)).use((req, res) => res.sendFile(path.join(dist, 'index.html')));
    const srv = web.listen(PORTA_TELA);
    vite = { close: async () => srv.close() };
  } else {
    const { createServer } = await import('vite');
    vite = await createServer({ root: raiz, logLevel: 'error', server: { port: PORTA_TELA, host: 'localhost', strictPort: true } });
    await vite.listen();
  }
  const { chromium, devices } = require('playwright');
  const navegador = await chromium.launch({ executablePath: chromiumInstalado(), args: ['--autoplay-policy=no-user-gesture-required'] });

  let ipFalso = 0;
  const novoContexto = async (email, opcoes = {}, lang = 'pt') => {
    const ctx = await navegador.newContext({ locale: lang === 'pt' ? 'pt-BR' : lang, ...opcoes });
    await ctx.addInitScript((l) => {
      localStorage.setItem('lorflux_onboarded', '1');
      localStorage.setItem('lorflux_language', l);
      localStorage.setItem('lorflux_cookie_consent', JSON.stringify({ status: 'rejected', date: new Date().toISOString(), version: 1 }));
    }, lang);
    if (email) {
      const r = await ctx.request.post(`${API}/auth/login`, { data: { email, password: SENHA }, headers: { 'X-Forwarded-For': `10.98.0.${++ipFalso}` } });
      if (!r.ok()) throw new Error(`login ${email}: ${r.status()}`);
    }
    return ctx;
  };
  const novaPagina = async (ctx) => {
    const pg = await ctx.newPage();
    await pg.setExtraHTTPHeaders({ 'X-Forwarded-For': `10.99.0.${++ipFalso}` });
    pg.errosJs = [];
    pg.on('pageerror', e => pg.errosJs.push(String(e)));
    return pg;
  };
  const pixel = devices['Pixel 7'];
  const print = (pg, nome, opc = {}) => pg.screenshot({ path: path.join(saida, `${nome}.png`), ...opc });
  const lerLegendaNoCdn = (url) => fs.existsSync(path.join(dirCdn, new URL(url).pathname));

  // Abre o episódio no player (desktop ou celular). Devolve a página.
  const abrirPlayer = async (pg, serie, titulo) => {
    await pg.goto(`${TELA}/?abrir=${serie._id}&tipo=vcine`);
    await pg.getByText(titulo, { exact: false }).first().click();
    await pg.locator('video').first().waitFor({ timeout: 30000 });
  };
  const estadoDasFaixas = (pg) => pg.evaluate(() => {
    const v = document.querySelector('video');
    return { n: v.textTracks.length, faixas: Array.from(v.textTracks).map(t => ({ lang: t.language, mode: t.mode, cues: t.cues ? t.cues.length : null })), t: v.currentTime, readyState: v.readyState };
  });
  const posicionar = async (pg, seg = 2) => {
    await pg.waitForFunction(() => document.querySelector('video')?.readyState >= 2, null, { timeout: 30000 });
    await pg.evaluate((s) => { const v = document.querySelector('video'); v.muted = true; v.currentTime = s; return v.play().catch(() => {}); }, seg);
    await pg.waitForTimeout(800);
  };
  const cuesAtivos = (pg) => pg.evaluate(() => {
    const v = document.querySelector('video');
    return Array.from(v.textTracks).filter(t => t.mode === 'showing').map(t => ({ lang: t.language, ativos: t.activeCues ? Array.from(t.activeCues).map(c => c.text) : [] }));
  });

  const pularAnuncio = async (pg) => {
    await pg.waitForFunction(() => { const b = Array.from(document.querySelectorAll('button')).find(x => /^(pular|skip)/i.test(x.innerText.trim())); return b && !/\d+\s*s/i.test(b.innerText); }, null, { timeout: 20000 });
    await pg.getByRole('button', { name: /^(Pular|Skip)/i }).click();
  };
  const assinarWebhook = (payloadObj) => {
    const stripe = require(path.join(raiz, 'node_modules/stripe'))('sk_test_local_e2e_nao_e_chave_real');
    const payload = JSON.stringify(payloadObj);
    return { payload, sig: stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET }) };
  };
  const enviarWebhook = async (payloadObj, sigRuim = false) => {
    const { payload, sig } = assinarWebhook(payloadObj);
    const r = await fetch(`${API}/payment/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'stripe-signature': sigRuim ? 't=1,v1=abc' : sig, 'X-Forwarded-For': `10.97.0.${++ipFalso}` }, body: payload });
    return r.status;
  };
  const eventoDaCompra = (s, extra = {}) => ({
    id: `evt_${s.id}`, object: 'event', type: 'checkout.session.completed',
    data: { object: { id: s.id, object: 'checkout.session', metadata: s.args.metadata, amount_total: s.args.line_items[0].price_data.unit_amount, currency: 'brl', payment_status: 'paid', payment_intent: `pi_${s.id}`, ...extra } },
  });

  // O admin salva pela tela: abre Admin > Gerenciar Conteúdo e a lista de obras.
  const irParaGerenciar = async (pg) => {
    await pg.goto(`${TELA}/`);
    await pg.getByText('Admin', { exact: true }).first().click();
    await pg.getByText('Gerenciar Conteúdo').first().click();
  };
  const linhaDaObra = (pg, titulo) => pg.locator('div.divide-y > div', { hasText: titulo }).first();

  // ═════════════════════════ PASSOS ═════════════════════════
  const passos = {
    // 1. Legenda (admin)
    async '1'() {
      const ctx = await novoContexto('admin-e2e@lorflux.local', { viewport: { width: 1280, height: 900 } });
      const pg = await novaPagina(ctx);
      await irParaGerenciar(pg);
      await linhaDaObra(pg, 'Obra Fechada E2E').locator('button[title="Gerenciar episódios"]').click();
      await pg.locator('button[title="Legendas e capas por idioma"]').first().click();
      const dlg = pg.getByRole('dialog');
      await dlg.waitFor();
      const enviar = async (rotulo, arquivo) => {
        const [fc] = await Promise.all([pg.waitForEvent('filechooser'), dlg.getByRole('button', { name: rotulo }).click()]);
        await fc.setFiles(path.join(fx, arquivo));
      };
      await enviar('Enviar legenda Português (PT-BR)', 'pt.srt');
      await dlg.getByText('Legenda salva.').waitFor({ timeout: 15000 });
      await enviar('Enviar legenda English', 'en.vtt');
      await pg.waitForFunction(() => document.querySelectorAll('[role=dialog] [role=status]').length > 0);
      await enviar('Enviar legenda 中文', 'zh.srt');
      await pg.waitForTimeout(600);
      await print(pg, '01-admin-legendas-enviadas');
      let e = await Episode.findById(ep1._id).lean();
      conferir(e.subtitles.length === 3, `3 legendas gravadas (${e.subtitles.map(s => s.language).join(',')})`);
      const ptAntiga = e.subtitles.find(s => s.language === 'pt').url;
      conferir(lerLegendaNoCdn(ptAntiga), 'arquivo PT no CDN');
      const vttPt = fs.readFileSync(path.join(dirCdn, new URL(ptAntiga).pathname), 'utf8');
      conferir(vttPt.startsWith('WEBVTT') && vttPt.includes('00:00:00.200 --> 00:00:25.000') && !vttPt.includes('\r'), 'SRT com BOM e CRLF virou WebVTT limpo');
      // trocar PT: o antigo some do Bunny
      await enviar('Trocar legenda Português (PT-BR)', 'pt2.srt');
      await dlg.getByText('Legenda salva.').waitFor({ timeout: 15000 });
      await pg.waitForTimeout(500);
      e = await Episode.findById(ep1._id).lean();
      const ptNova = e.subtitles.find(s => s.language === 'pt').url;
      conferir(ptNova !== ptAntiga, 'a troca gerou outra URL');
      conferir(!lerLegendaNoCdn(ptAntiga), 'o arquivo PT antigo saiu do Bunny');
      conferir(lerLegendaNoCdn(ptNova), 'o arquivo PT novo está no CDN');
      // png disfarçado de .srt
      await enviar('Trocar legenda English', 'png-disfarcado.srt');
      await dlg.locator('[role=status]').getByText(/legenda de texto|UTF-8|horários/).waitFor({ timeout: 15000 });
      const msg = await dlg.locator('[role=status]').innerText();
      await print(pg, '01-admin-png-recusado');
      conferir(true, `.png renomeado para .srt recusado com a mensagem: "${msg}"`);
      e = await Episode.findById(ep1._id).lean();
      conferir(lerLegendaNoCdn(e.subtitles.find(s => s.language === 'en').url), 'a legenda EN anterior continua intacta depois da recusa');
      // volta o PT original para os passos seguintes
      await enviar('Trocar legenda Português (PT-BR)', 'pt.srt');
      await dlg.getByText('Legenda salva.').waitFor({ timeout: 15000 });
      conferir(pg.errosJs.length === 0, `sem erro de JavaScript na tela (${pg.errosJs.join(' | ')})`);
      await ctx.close();
    },

    // 2. Legenda (leitor): PT ligada, trocar para EN, sem legenda, ES sem legenda, no celular também
    async '2'() {
      for (const [rotulo, opc] of [['desktop', { viewport: { width: 1280, height: 800 } }], ['celular', { ...pixel }]]) {
        console.log(`  -- ${rotulo}`);
        const ctx = await novoContexto('leitor-a@lorflux.local', opc, 'pt');
        const pg = await novaPagina(ctx);
        await abrirPlayer(pg, obra, 'Capitulo Livre 1');
        await posicionar(pg, 2);
        let f = await estadoDasFaixas(pg);
        conferir(f.n >= 1, `${rotulo}: <track> no <video> (o player só monta a do idioma em uso, carregada sob demanda): ${f.faixas.map(x => x.lang + ':' + x.mode).join(', ')}`);
        conferir(f.faixas.find(x => x.lang === 'pt')?.mode === 'showing', `${rotulo}: interface em PT já liga a legenda PT`);
        let c = await cuesAtivos(pg);
        conferir(c[0]?.ativos.some(t => /PORTUGUÊS/.test(t)), `${rotulo}: cue PT ativa no tempo ${f.t.toFixed(1)}s (${JSON.stringify(c)})`);
        await pg.locator('video').evaluate(v => v.pause());
        await print(pg, `02-leitor-${rotulo}-pt`);
        // botões
        const grupo = pg.getByRole('group', { name: /legenda/i });
        await grupo.getByRole('button', { name: 'English' }).click();
        await pg.waitForTimeout(800);
        c = await cuesAtivos(pg);
        conferir(c.length === 1 && c[0].lang === 'en' && c[0].ativos.some(t => /ENGLISH/.test(t)), `${rotulo}: trocou para English (${JSON.stringify(c)})`);
        await print(pg, `02-leitor-${rotulo}-en`);
        await grupo.getByRole('button', { name: '中文' }).click();
        await pg.waitForTimeout(800);
        c = await cuesAtivos(pg);
        conferir(c.length === 1 && c[0].lang === 'zh' && c[0].ativos.some(t => /中文字幕/.test(t)), `${rotulo}: trocou para 中文 (${JSON.stringify(c)})`);
        await grupo.getByRole('button', { name: 'Sem legenda' }).click();
        await pg.waitForTimeout(500);
        c = await cuesAtivos(pg);
        conferir(c.length === 0, `${rotulo}: Sem legenda não mostra nenhuma faixa`);
        await print(pg, `02-leitor-${rotulo}-sem-legenda`);
        conferir(pg.errosJs.length === 0, `${rotulo}: sem erro de JavaScript (${pg.errosJs.join(' | ')})`);
        await ctx.close();
      }
      // interface em English: já liga EN. Interface em Español: sem legenda em ES, começa sem.
      for (const [lang, esperado] of [['en', 'en'], ['es', null]]) {
        const ctx = await novoContexto('leitor-a@lorflux.local', { viewport: { width: 1280, height: 800 } }, lang);
        const pg = await novaPagina(ctx);
        await pg.goto(`${TELA}/?abrir=${obra._id}&tipo=vcine`);
        await pg.getByText('Capitulo Livre 1').first().click();
        await pg.locator('video').first().waitFor({ timeout: 30000 });
        await posicionar(pg, 2);
        const f = await estadoDasFaixas(pg);
        const ligadas = f.faixas.filter(x => x.mode === 'showing').map(x => x.lang);
        conferir(esperado ? ligadas.join() === esperado : ligadas.length === 0, `interface ${lang}: faixa ligada = [${ligadas}] (esperado ${esperado ?? 'nenhuma'})`);
        await print(pg, `02-leitor-interface-${lang}`);
        await ctx.close();
      }
      // porta de acesso: a legenda do episódio pago não sai para quem não tem direito
      const r = await fetch(`${API}/midia-idioma/episodios/${ep2._id}/legendas/pt`);
      conferir([401, 403, 404].includes(r.status), `GET legenda de episódio pago sem login: ${r.status}`);
    },

    // p. sonda: onde a legenda é desenhada no celular com os controles escondidos
    async 'p'() {
      for (const [rotulo, opc] of [['celular', { ...pixel }], ['desktop', { viewport: { width: 1280, height: 800 } }]]) {
        const ctx = await novoContexto('leitor-a@lorflux.local', opc, 'pt');
        const pg = await novaPagina(ctx);
        await abrirPlayer(pg, obra, 'Capitulo Livre 1');
        await posicionar(pg, 2);
        await pg.waitForTimeout(4500); // controles somem sozinhos
        const g = await pg.evaluate(() => { const v = document.querySelector('video'); const r = v.getBoundingClientRect(); return { video: [r.top, r.bottom, r.height], innerH: innerHeight, vv: visualViewport.height, dpr: devicePixelRatio, paused: v.paused, vw: v.videoWidth, vh: v.videoHeight }; });
        console.log('   opacidade da barra de cima depois de 4,5 s tocando:', await pg.evaluate(() => getComputedStyle(document.querySelector('button[aria-label=Fechar]').parentElement).opacity));
        console.log('   geometria', rotulo, JSON.stringify(g));
        console.log('   cues', rotulo, JSON.stringify(await cuesAtivos(pg)), JSON.stringify(await estadoDasFaixas(pg)));
        await pg.locator('video').evaluate(v => v.pause());
        await pg.waitForTimeout(500);
        await print(pg, `02-sonda-${rotulo}-pausado-controles-escondidos`);
        console.log('   cue-DOM', JSON.stringify(await pg.evaluate(() => { const v = document.querySelector('video'); const t = v.textTracks[0]; const c = t.activeCues && t.activeCues[0]; return c ? { start: c.startTime, end: c.endTime, line: c.line, pos: c.position, size: c.size, snap: c.snapToLines } : null; })));
        await pg.locator('video').evaluate(v => v.play());
        await print(pg, `02-sonda-${rotulo}-controles-escondidos`);
        await ctx.close();
      }
    },

    // f. sonda da tela cheia no Chromium headless
    async 'f'() {
      const ctx = await novoContexto('leitor-a@lorflux.local', { ...pixel });
      const pg = await novaPagina(ctx);
      await pg.goto(`${TELA}/`);
      await ctx.addInitScript(() => {
        const orig = Element.prototype.requestFullscreen;
        window.__fs = [];
        Element.prototype.requestFullscreen = function (...a) {
          const ativo = navigator.userActivation.isActive;
          const r = orig.apply(this, a);
          Promise.resolve(r).then(() => window.__fs.push({ ok: true, ativo, t: Date.now() }), (e) => window.__fs.push({ ok: false, ativo, erro: String(e) , t: Date.now()}));
          return r;
        };
      });
      const pg2 = await novaPagina(ctx);
      await pg2.goto(`${TELA}/?abrir=${obra._id}&tipo=vcine`);
      await pg2.getByText('Capitulo Livre 1').first().waitFor({ timeout: 20000 });
      await pg2.getByText('Capitulo Livre 1').first().click();
      await pg2.locator('video').first().waitFor();
      await pg2.waitForTimeout(1500);
      console.log('   tentativas', JSON.stringify(await pg2.evaluate(() => ({ fs: window.__fs, el: document.fullscreenElement && document.fullscreenElement.tagName }))));
      console.log('   ambiente', JSON.stringify(await pg.evaluate(() => ({ coarse: matchMedia('(pointer: coarse)').matches, enabled: document.fullscreenEnabled, tem: typeof document.documentElement.requestFullscreen, ua: navigator.userActivation && navigator.userActivation.isActive }))));
      await pg.locator('body').click({ position: { x: 50, y: 50 } });
      console.log('   ativacao', await pg.evaluate(() => navigator.userActivation.isActive));
      console.log('   pedido manual', await pg.evaluate(async () => { try { await document.documentElement.requestFullscreen({ navigationUI: 'hide' }); return 'ok ' + (document.fullscreenElement === document.documentElement); } catch (e) { return 'erro ' + e.message; } }));
      await ctx.close();
    },

    // 3. Legenda (autor)
    async '3'() {
      const ctx = await novoContexto('autor-e2e@lorflux.local', { viewport: { width: 1280, height: 900 } });
      const pg = await novaPagina(ctx);
      await pg.goto(`${TELA}/`);
      await pg.getByText('Conta', { exact: true }).first().click();
      await pg.getByText('Meu Estúdio').first().click();
      await pg.getByText('Obras', { exact: true }).click();
      await pg.getByText('Obra do Autor E2E').first().click();
      await pg.locator(`[data-testid=portal-midia-ep-${epRasc._id}]`).waitFor({ timeout: 15000 });
      await print(pg, '03-autor-lista-capitulos');
      conferir(await pg.locator(`[data-testid=portal-midia-ep-${epAnalise._id}]`).count() === 0, 'capítulo em análise não oferece o botão');
      conferir(await pg.locator(`[data-testid=portal-midia-ep-${epNoAr._id}]`).count() === 0, 'capítulo no ar não oferece o botão');
      await pg.locator(`[data-testid=portal-midia-ep-${epRasc._id}]`).click();
      const dlg = pg.getByRole('dialog');
      await dlg.waitFor();
      const [fc] = await Promise.all([pg.waitForEvent('filechooser'), dlg.getByRole('button', { name: 'Enviar legenda English' }).click()]);
      await fc.setFiles(path.join(fx, 'en.vtt'));
      await dlg.getByText('Legenda salva.').waitFor({ timeout: 15000 });
      await print(pg, '03-autor-legenda-enviada');
      const e = await Episode.findById(epRasc._id).lean();
      conferir(e.subtitles.some(s => s.language === 'en'), 'legenda EN gravada no capítulo em rascunho');
      // Recusas pelo servidor (a tela nem mostra o botão), com o cookie do autor
      for (const [ep, nome] of [[epNoAr, 'no ar'], [epAnalise, 'em análise']]) {
        const r = await ctx.request.put(`${API}/midia-idioma/episodios/${ep._id}/legendas/en`, { multipart: { arquivo: { name: 'en.vtt', mimeType: 'text/vtt', buffer: fs.readFileSync(path.join(fx, 'en.vtt')) } }, headers: { 'X-Forwarded-For': `10.96.0.${++ipFalso}` } });
        const corpo = await r.json().catch(() => ({}));
        conferir(r.status() === 403 && /moderador/.test(corpo.error || ''), `capítulo ${nome}: ${r.status()} "${corpo.error}"`);
      }
      // O que o autor VÊ se o capítulo mudar sob o botão: a mensagem do servidor aparece no diálogo
      await Episode.updateOne({ _id: epRasc._id }, { $set: { submittedAt: new Date() } });
      const [fc2] = await Promise.all([pg.waitForEvent('filechooser'), dlg.getByRole('button', { name: 'Trocar legenda English' }).click()]);
      await fc2.setFiles(path.join(fx, 'en.vtt'));
      await dlg.locator('[role=status]').getByText(/moderador/).waitFor({ timeout: 15000 });
      await print(pg, '03-autor-recusa-na-tela');
      conferir(true, 'a mensagem "peça ao moderador" aparece no diálogo quando o capítulo já foi enviado');
      await Episode.updateOne({ _id: epRasc._id }, { $set: { submittedAt: null } });
      conferir(pg.errosJs.length === 0, `sem erro de JavaScript (${pg.errosJs.join(' | ')})`);
      await ctx.close();
    },

    // 4. Capa por idioma
    async '4'() {
      const ctx = await novoContexto('admin-e2e@lorflux.local', { viewport: { width: 1280, height: 900 } });
      const pg = await novaPagina(ctx);
      await irParaGerenciar(pg);
      // capa da obra EN
      await linhaDaObra(pg, 'Obra Fechada E2E').locator('button[title="Capas por idioma"]').click();
      const dlg = pg.getByRole('dialog');
      await dlg.waitFor();
      let [fc] = await Promise.all([pg.waitForEvent('filechooser'), dlg.getByRole('button', { name: 'Enviar capa English' }).click()]);
      await fc.setFiles(path.join(fx, 'capa-en.png'));
      await dlg.getByText('Capa salva.').waitFor({ timeout: 15000 });
      await print(pg, '04-admin-capa-obra-en');
      await dlg.getByRole('button', { name: 'Fechar' }).click();
      // capa do episódio EN
      await linhaDaObra(pg, 'Obra Fechada E2E').locator('button[title="Gerenciar episódios"]').click();
      await pg.locator('button[title="Legendas e capas por idioma"]').first().click();
      [fc] = await Promise.all([pg.waitForEvent('filechooser'), pg.getByRole('dialog').getByRole('button', { name: 'Enviar capa English' }).click()]);
      await fc.setFiles(path.join(fx, 'capa-ep-en.jpg'));
      await pg.getByRole('dialog').getByText('Capa salva.').waitFor({ timeout: 15000 });
      await ctx.close();
      const s = await Series.findById(obra._id).lean();
      const e = await Episode.findById(ep1._id).lean();
      const capaObraEn = s.coverByLang?.en, capaEpEn = e.thumbnailByLang?.en;
      conferir(!!capaObraEn && lerLegendaNoCdn(capaObraEn), `capa da obra EN gravada (${capaObraEn})`);
      conferir(!!capaEpEn && lerLegendaNoCdn(capaEpEn), `capa do episódio EN gravada (${capaEpEn})`);
      // leitor em English: abas e detalhe mostram a nova; em PT a original
      const srcsDaPagina = async (lang, nome) => {
        const c = await novoContexto('leitor-a@lorflux.local', { viewport: { width: 1280, height: 900 } }, lang);
        const p = await novaPagina(c);
        await p.goto(`${TELA}/`);
        await p.getByText('V-SHOW', { exact: true }).first().click();
        await p.waitForTimeout(2500);
        const lista = await p.evaluate(() => Array.from(document.images).map(i => i.currentSrc || i.src));
        await print(p, `04-leitor-home-${nome}`);
        await p.goto(`${TELA}/?abrir=${obra._id}&tipo=vcine`);
        await p.getByText('Capitulo Livre 1').first().waitFor({ timeout: 20000 });
        await p.waitForTimeout(1000);
        const detalhe = await p.evaluate(() => Array.from(document.images).map(i => i.currentSrc || i.src));
        await print(p, `04-leitor-detalhe-${nome}`);
        await c.close();
        return { lista, detalhe };
      };
      const en = await srcsDaPagina('en', 'en');
      conferir(en.lista.some(u => u.includes(path.basename(capaObraEn))), 'interface EN: a lista/abas usa a capa da obra em EN');
      conferir(en.detalhe.some(u => u.includes(path.basename(capaObraEn))) && en.detalhe.some(u => u.includes(path.basename(capaEpEn))), 'interface EN: o detalhe usa a capa EN da obra e do episódio');
      const pt = await srcsDaPagina('pt', 'pt');
      conferir(!pt.lista.some(u => u.includes(path.basename(capaObraEn))) && !pt.detalhe.some(u => u.includes(path.basename(capaEpEn))), 'interface PT: nenhuma capa EN aparece, vale a original');
      // remover: volta a original, arquivo some do Bunny
      const ctx2 = await novoContexto('admin-e2e@lorflux.local', { viewport: { width: 1280, height: 900 } });
      for (const rota of [`obras/${obra._id}/capa/en`, `episodios/${ep1._id}/capa/en`]) {
        const r = await ctx2.request.delete(`${API}/midia-idioma/${rota}`, { headers: { 'X-Forwarded-For': `10.95.0.${++ipFalso}` } });
        conferir(r.ok(), `DELETE ${rota.split('/')[0]} capa EN: ${r.status()}`);
      }
      await ctx2.close();
      conferir(!lerLegendaNoCdn(capaObraEn) && !lerLegendaNoCdn(capaEpEn), 'as capas EN removidas saíram do Bunny');
      const en2 = await srcsDaPagina('en', 'en-depois-de-remover');
      conferir(!en2.lista.some(u => u.includes(path.basename(capaObraEn))), 'depois de remover, EN volta à capa original');
      conferir(pg.errosJs.length === 0, `sem erro de JavaScript (${pg.errosJs.join(' | ')})`);
    },

    // 5. Tela cheia no celular e no computador
    async '5'() {
      const abrirNoCelular = async (ctx) => {
        const pg = await novaPagina(ctx);
        await pg.goto(`${TELA}/?abrir=${obra._id}&tipo=vcine`);
        await pg.getByText('Capitulo Livre 1').first().waitFor({ timeout: 20000 });
        return pg;
      };
      const emTelaCheia = (pg) => pg.evaluate(() => document.fullscreenElement === document.documentElement);
      // a) sem anúncio
      let ctx = await novoContexto('leitor-a@lorflux.local', { ...pixel });
      let pg = await abrirNoCelular(ctx);
      await pg.getByText('Capitulo Livre 1').first().click();
      await pg.locator('video').first().waitFor();
      await pg.waitForTimeout(800);
      conferir(await emTelaCheia(pg), 'celular, sem anúncio: entrou em tela cheia ao abrir o vídeo');
      await print(pg, '05-celular-sem-anuncio-tela-cheia');
      conferir(await pg.getByRole('button', { name: 'Tela cheia' }).count() === 0, 'celular: o botão de tela cheia do player some com a página em tela cheia');
      // trocar de app e voltar: não fecha
      await pg.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await pg.evaluate(() => document.exitFullscreen());
      await pg.waitForTimeout(400);
      await pg.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await pg.waitForTimeout(400);
      conferir(await pg.locator('video').count() === 1, 'trocar de app e voltar: o player NÃO fecha');
      await pg.locator('video').click({ position: { x: 100, y: 200 } });
      await pg.waitForTimeout(600);
      conferir(await emTelaCheia(pg), 'depois da volta, o próximo toque no vídeo volta à tela cheia');
      // botão voltar do Android = o navegador sai da tela cheia com a página visível: fecha o player
      await pg.waitForTimeout(2000); // fora da janela de 1,5 s depois da volta do app
      await pg.evaluate(() => document.exitFullscreen());
      await pg.waitForTimeout(1800);
      conferir(await pg.locator('video').count() === 0, 'botão voltar (saída da tela cheia com a página visível): o player fecha de uma vez');
      conferir(!(await pg.evaluate(() => !!document.fullscreenElement)), 'depois de fechar, a tela cheia está desligada');
      await print(pg, '05-celular-depois-do-voltar');
      await ctx.close();

      // b) fechar pelo X sai da tela cheia
      ctx = await novoContexto('leitor-a@lorflux.local', { ...pixel });
      pg = await abrirNoCelular(ctx);
      await pg.getByText('Capitulo Livre 1').first().click();
      await pg.locator('video').first().waitFor();
      await pg.waitForTimeout(800);
      await pg.getByRole('button', { name: 'Fechar' }).first().click();
      await pg.waitForTimeout(800);
      conferir(!(await pg.evaluate(() => !!document.fullscreenElement)), 'fechar o player pelo X sai da tela cheia');
      await ctx.close();

      // c) navegador recusa: não quebra; o primeiro toque tenta de novo
      ctx = await novoContexto('leitor-a@lorflux.local', { ...pixel });
      await ctx.addInitScript(() => {
        const orig = Element.prototype.requestFullscreen;
        window.__recusas = 0;
        Element.prototype.requestFullscreen = function (...a) {
          if (window.__recusas < 1) { window.__recusas++; return Promise.reject(new TypeError('recusado de propósito')); }
          return orig.apply(this, a);
        };
      });
      pg = await abrirNoCelular(ctx);
      await pg.getByText('Capitulo Livre 1').first().click();
      await pg.locator('video').first().waitFor();
      await pg.waitForTimeout(800);
      conferir(!(await emTelaCheia(pg)) && await pg.locator('video').count() === 1, 'recusa do navegador: segue sem tela cheia e o player continua aberto');
      await pg.locator('video').click({ position: { x: 100, y: 200 } });
      await pg.waitForTimeout(800);
      conferir(await emTelaCheia(pg), 'depois da recusa, o primeiro toque no vídeo entra em tela cheia');
      conferir(pg.errosJs.length === 0, `recusa sem erro de JavaScript (${pg.errosJs.join(' | ')})`);
      await ctx.close();

      // d) com anúncio
      await Ad.create({ title: 'Anúncio E2E', image_url: `${CDN}/capa-original.jpg`, advertiser: 'Teste', isActive: true });
      ctx = await novoContexto('leitor-a@lorflux.local', { ...pixel });
      pg = await abrirNoCelular(ctx);
      await pg.getByText('Capitulo Livre 1').first().click();
      await pg.getByText('Anúncio E2E').waitFor({ timeout: 15000 });
      await pg.waitForTimeout(600);
      conferir(await emTelaCheia(pg), 'celular, COM anúncio: já entra em tela cheia durante o anúncio');
      await print(pg, '05-celular-anuncio-tela-cheia');
      await pularAnuncio(pg);
      await pg.locator('video').first().waitFor({ timeout: 15000 });
      await pg.waitForTimeout(500);
      conferir(await emTelaCheia(pg), 'depois do anúncio, o vídeo segue em tela cheia');
      await print(pg, '05-celular-depois-do-anuncio');
      await ctx.close();

      // e) computador: nada muda
      ctx = await novoContexto('leitor-a@lorflux.local', { viewport: { width: 1280, height: 800 } });
      pg = await novaPagina(ctx);
      await pg.goto(`${TELA}/?abrir=${obra._id}&tipo=vcine`);
      await pg.getByText('Capitulo Livre 1').first().click();
      await Promise.race([pg.locator('video').first().waitFor({ timeout: 20000 }), pg.getByText('Anúncio E2E').waitFor({ timeout: 20000 })]);
      if (await pg.getByText('Anúncio E2E').count()) await pularAnuncio(pg);
      await pg.locator('video').first().waitFor({ timeout: 15000 });
      await pg.waitForTimeout(600);
      conferir(!(await pg.evaluate(() => !!document.fullscreenElement)), 'computador: NÃO entra em tela cheia sozinho');
      conferir(await pg.getByRole('button', { name: 'Tela cheia' }).count() === 1, 'computador: o botão de tela cheia do player continua');
      await print(pg, '05-computador-sem-tela-cheia');
      await ctx.close();
      await Ad.deleteMany({});
    },

    // 6. Bilhete, painel
    async '6'() {
      const ctx = await novoContexto('admin-e2e@lorflux.local', { viewport: { width: 1280, height: 1000 } });
      const pg = await novaPagina(ctx);
      await irParaGerenciar(pg);
      const abrirEdicao = async () => {
        await linhaDaObra(pg, 'Obra Fechada E2E').locator('button[title="Editar título, gênero e descrição"]').click();
        await pg.getByText('Bilhete de Cinema', { exact: true }).waitFor();
      };
      const salvar = async () => { await pg.getByRole('button', { name: 'SALVAR ALTERAÇÕES' }).click(); await pg.waitForTimeout(1200); };
      const msg = async () => (await pg.locator('form p.text-center').allInnerTexts()).join(' ');
      await abrirEdicao();
      // preço sem fechada
      await pg.locator('div', { has: pg.getByText(/Preço do bilhete/) }).last().locator('input').fill('6,50');
      await salvar();
      let m = await msg();
      await print(pg, '06-painel-preco-sem-fechada');
      conferir(/fechada/i.test(m), `preço sem obra fechada recusado: "${m}"`);
      // fechada + preço
      await pg.getByTestId('serie-fechada').check();
      await salvar();
      m = await msg();
      let s = await Series.findById(obra._id).lean();
      conferir(s.isFechada === true && s.bilhetePrecoCents === 650, `fechada + R$ 6,50 salvo (${s.isFechada}, ${s.bilhetePrecoCents}) msg="${m}"`);
      await print(pg, '06-painel-fechada-650');
      await pg.waitForTimeout(1000); // a janela fecha sozinha depois de salvar
      await abrirEdicao();
      conferir(await pg.locator('div', { has: pg.getByText(/Preço do bilhete/) }).last().locator('input').inputValue() === '6,50', 'ao reabrir, o preço volta como 6,50');
      // original + data de saída
      await pg.getByTestId('serie-licenca-ate').fill('2027-03-31');
      await pg.getByTestId('serie-original').check();
      const dataAposOriginal = await pg.getByTestId('serie-licenca-ate').count() ? await pg.getByTestId('serie-licenca-ate').inputValue().catch(() => null) : 'campo some';
      conferir(true, `ao marcar Original o campo de data de saída ${dataAposOriginal === 'campo some' ? 'some da tela' : `fica "${dataAposOriginal}"`}`);
      await print(pg, '06-painel-original-marcado');
      // recusa de Original + data pelo servidor (caminho que a tela já impede)
      const r = await ctx.request.put(`${API}/content/series/${obra._id}`, { data: { isOriginal: true, licencaAte: '2027-03-31T12:00:00Z' }, headers: { 'X-Forwarded-For': `10.94.0.${++ipFalso}` } });
      const corpo = await r.json().catch(() => ({}));
      conferir(r.status() === 400 && /Original/.test(corpo.error || ''), `servidor recusa Original com data de saída: ${r.status()} "${corpo.error}"`);
      await salvar();
      s = await Series.findById(obra._id).lean();
      conferir(s.isOriginal === true && !s.licencaAte, `Original salvo sem data de saída (isOriginal=${s.isOriginal}, licencaAte=${s.licencaAte})`);
      await ctx.close();
      // selo nas listas e no detalhe (as 3 abas)
      const ctxL = await novoContexto('leitor-a@lorflux.local', { viewport: { width: 1280, height: 900 } });
      const pgL = await novaPagina(ctxL);
      await pgL.goto(`${TELA}/`);
      await pgL.getByText('V-SHOW', { exact: true }).first().click();
      await pgL.waitForTimeout(2500);
      const selosHome = await pgL.getByText('Lorflux Original').count();
      await print(pgL, '06-selo-home');
      conferir(selosHome > 0, `selo "Lorflux Original" na lista da aba inicial (${selosHome})`);
      for (const aba of ['hqcine', 'vcine', 'hiqua']) {
        await Series.updateOne({ _id: obra._id }, { $set: { content_type: aba } });
        await pgL.goto(`${TELA}/?abrir=${obra._id}&tipo=${aba}`);
        await pgL.waitForTimeout(2500);
        const n = await pgL.getByText('Lorflux Original').count();
        await print(pgL, `06-selo-detalhe-${aba}`);
        conferir(n > 0, `selo no detalhe da aba ${aba} (${n})`);
      }
      await Series.updateOne({ _id: obra._id }, { $set: { content_type: 'vcine', isOriginal: false } });
      await ctxL.close();
    },

    // 7. Bilhete, compra
    async '7'() {
      await Series.updateOne({ _id: obra._id }, { $set: { isFechada: true, bilhetePrecoCents: 650, isOriginal: false, licencaAte: null } });
      const ctx = await novoContexto('leitor-a@lorflux.local', { viewport: { width: 1280, height: 900 } });
      const pg = await novaPagina(ctx);
      await pg.goto(`${TELA}/?abrir=${obra._id}&tipo=vcine`);
      await pg.getByText('Capitulo Pago 2').first().click();
      const botao = pg.getByTestId('bilhete-comprar');
      await botao.waitFor({ timeout: 20000 });
      const txt = (await botao.innerText()).replace(/\s/g, ' ');
      await print(pg, '07-convite-com-bilhete');
      conferir(/Comprar o bilhete desta obra · R\$\s?6,50/.test(txt), `botão do convite: "${txt}"`);
      conferir(await pg.getByText(/assinar/i).count() > 0, 'o "Quero assinar" continua ao lado');
      await Promise.all([pg.waitForURL(/checkout-falso/, { timeout: 15000 }), botao.click()]);
      await print(pg, '07-checkout-simulado');
      const s = sessoes[sessoes.length - 1];
      conferir(s && s.args.mode === 'payment' && s.args.line_items[0].price_data.unit_amount === 650 && s.args.line_items[0].price_data.currency === 'brl', 'sessão criada: mode payment, BRL, 650 centavos');
      conferir(s.args.metadata.userId === String(leitorA._id) && s.args.metadata.seriesId === String(obra._id), 'metadata com o usuário do token e a obra');
      conferir(await BilheteCinema.countDocuments({}) === 0, 'criar a sessão NÃO grava bilhete');
      // webhook: assinatura ruim recusada; correta grava; reenvio não duplica
      conferir(await enviarWebhook(eventoDaCompra(s), true) === 400, 'webhook com assinatura errada: 400');
      conferir(await BilheteCinema.countDocuments({}) === 0, 'assinatura errada não grava bilhete');
      conferir(await enviarWebhook(eventoDaCompra(s, { payment_status: 'unpaid' })) === 200 && await BilheteCinema.countDocuments({}) === 0, 'sessão não paga: 200, nada gravado');
      conferir(await enviarWebhook(eventoDaCompra(s)) === 200, 'webhook assinado: 200');
      conferir(await enviarWebhook(eventoDaCompra(s)) === 200, 'reenvio do mesmo webhook: 200');
      const bs = await BilheteCinema.find({}).lean();
      conferir(bs.length === 1 && bs[0].amountCents === 650 && bs[0].authorShareCents === 520 && bs[0].platformShareCents === 130, `1 bilhete, 650 = 520 autor + 130 plataforma (${bs.length})`);
      await pg.goto(`${TELA}/?bilhete=success`);
      await pg.getByTestId('bilhete-thanks').waitFor({ timeout: 15000 });
      await print(pg, '07-bilhete-confirmado');
      conferir(/Bilhete confirmado/.test(await pg.getByTestId('bilhete-thanks').innerText()), 'cartão "Bilhete confirmado" na volta do checkout');
      await pg.getByRole('button', { name: 'FECHAR' }).click();
      await pg.goto(`${TELA}/?abrir=${obra._id}&tipo=vcine`);
      await pg.getByText('Capitulo Pago 2').first().click();
      await pg.locator('video').first().waitFor({ timeout: 20000 });
      await print(pg, '07-capitulo-pago-abre');
      conferir(await pg.getByTestId('bilhete-comprar').count() === 0, 'o capítulo pago ABRE para o comprador (sem convite)');
      await ctx.close();
      // outra conta continua sem acesso
      const ctxB = await novoContexto('leitor-b@lorflux.local', { viewport: { width: 1280, height: 900 } });
      const pgB = await novaPagina(ctxB);
      await pgB.goto(`${TELA}/?abrir=${obra._id}&tipo=vcine`);
      await pgB.getByText('Capitulo Pago 2').first().click();
      await pgB.getByTestId('bilhete-comprar').waitFor({ timeout: 20000 });
      await print(pgB, '07-outra-conta-sem-acesso');
      conferir(await pgB.locator('video').count() === 0, 'outra conta: segue com o convite, sem vídeo');
      await ctxB.close();
      // quem já assina não compra (409)
      await User.updateOne({ _id: leitorB._id }, { $set: { isPremium: true, premiumExpiresAt: new Date(Date.now() + 864e5 * 20) } });
      const ctxB2 = await novoContexto('leitor-b@lorflux.local');
      const r = await ctxB2.request.post(`${API}/bilhete/create-session`, { data: { seriesId: String(obra._id) }, headers: { 'X-Forwarded-For': `10.93.0.${++ipFalso}` } });
      conferir(r.status() === 409, `quem já assina não compra: ${r.status()}`);
      await ctxB2.close();
      await User.updateOne({ _id: leitorB._id }, { $set: { isPremium: false, premiumExpiresAt: null } });
    },

    // 8. Bilhete, catálogo
    async '8'() {
      const ctx = await novoContexto('leitor-a@lorflux.local', { viewport: { width: 1280, height: 900 } });
      const pg = await novaPagina(ctx);
      const tenta = async (rotulo) => {
        const r = await ctx.request.get(`${API}/content/episodes/${ep2._id}`, { headers: { 'X-Forwarded-For': `10.92.0.${++ipFalso}` } });
        return r.status();
      };
      conferir(await tenta() === 200, 'no catálogo: o comprador acessa o capítulo pago (API 200)');
      await Series.updateOne({ _id: obra._id }, { $set: { isPublished: false } });
      const st = await tenta();
      conferir(st === 404 || st === 403, `obra despublicada: a API corta o acesso (${st})`);
      await pg.goto(`${TELA}/?abrir=${obra._id}&tipo=vcine`);
      await pg.waitForTimeout(2500);
      await print(pg, '08-obra-despublicada');
      conferir(await pg.locator('video').count() === 0, 'obra despublicada: nenhum vídeo toca na tela');
      await Series.updateOne({ _id: obra._id }, { $set: { isPublished: true } });
      conferir(await tenta() === 200, 'republicada: o acesso volta, sem mexer no bilhete');
      await pg.goto(`${TELA}/?abrir=${obra._id}&tipo=vcine`);
      await pg.getByText('Capitulo Pago 2').first().click();
      await pg.locator('video').first().waitFor({ timeout: 20000 });
      await print(pg, '08-republicada-abre');
      conferir(true, 'republicada: o vídeo pago volta a abrir na tela');
      await ctx.close();
    },

    // 9. Aviso de 15 dias
    async '9'() {
      const dias = (n) => new Date(Date.now() + n * 864e5);
      emails.length = 0;
      await Series.updateOne({ _id: obra._id }, { $set: { licencaAte: dias(10), avisoSaidaEnviadoEm: null, isOriginal: false } });
      let r = await bilheteSvc.avisarSaidasProximas();
      conferir(r.length === 1 && r[0].enviados === 1, `1ª rodada: avisou ${JSON.stringify(r)}`);
      conferir(emails.length === 1 && emails[0].to === 'leitor-a@lorflux.local' && /sai do catálogo/.test(emails[0].subject), `e-mail ao comprador: "${emails[0]?.subject}"`);
      fs.writeFileSync(path.join(saida, '09-email-aviso.html'), emails[0]?.html || '');
      r = await bilheteSvc.avisarSaidasProximas();
      conferir(emails.length === 1 && r.length === 0, '2ª rodada NÃO repete o e-mail');
      // fora da janela e Original: nada
      await Series.updateOne({ _id: obra._id }, { $set: { licencaAte: dias(40), avisoSaidaEnviadoEm: null } });
      r = await bilheteSvc.avisarSaidasProximas();
      conferir(r.length === 0 && emails.length === 1, 'saída em 40 dias: ainda não avisa');
      await Series.updateOne({ _id: obra._id }, { $set: { licencaAte: dias(10), avisoSaidaEnviadoEm: null, isOriginal: true } });
      r = await bilheteSvc.avisarSaidasProximas();
      conferir(r.length === 0 && emails.length === 1, 'obra Original nunca é avisada');
      // data nova reabre o aviso (pela API do admin)
      await Series.updateOne({ _id: obra._id }, { $set: { isOriginal: false, licencaAte: dias(10), avisoSaidaEnviadoEm: new Date() } });
      const ctx = await novoContexto('admin-e2e@lorflux.local');
      const put = await ctx.request.put(`${API}/content/series/${obra._id}`, { data: { licencaAte: dias(12).toISOString() }, headers: { 'X-Forwarded-For': `10.91.0.${++ipFalso}` } });
      conferir(put.ok(), `admin muda a data de saída: ${put.status()}`);
      r = await bilheteSvc.avisarSaidasProximas();
      conferir(r.length === 1 && emails.length === 2, 'data nova reabre o aviso (novo e-mail)');
      // a API que alimentaria uma tela da Conta
      const ctxL = await novoContexto('leitor-a@lorflux.local');
      const me = await (await ctxL.request.get(`${API}/bilhete/me`, { headers: { 'X-Forwarded-For': `10.90.0.${++ipFalso}` } })).json();
      conferir(me.bilhetes?.[0]?.avisoDeSaida === true, `GET /bilhete/me traz avisoDeSaida=true (${JSON.stringify(me.bilhetes?.[0]?.saiDoCatalogoEm)})`);
      await ctx.close(); await ctxL.close();
    },

    // 10. Repasse
    async '10'() {
      await Series.updateOne({ _id: obra._id }, { $set: { licencaAte: null, isOriginal: false } });
      const ctx = await novoContexto('admin-e2e@lorflux.local', { viewport: { width: 1280, height: 1300 } });
      const pg = await novaPagina(ctx);
      await pg.goto(`${TELA}/`);
      await pg.getByText('Admin', { exact: true }).first().click();
      await pg.getByText('Royalties', { exact: true }).first().click();
      const bloco = pg.getByTestId('royalties-bilhete');
      await bloco.waitFor({ timeout: 20000 });
      await bloco.scrollIntoViewIfNeeded();
      await print(pg, '10-royalties-bilhete', { fullPage: true });
      const t = (await bloco.innerText()).replace(/\s+/g, ' ');
      conferir(/R\$\s?5,20/.test(t) && /R\$\s?1,30/.test(t), `bloco mostra autor R$ 5,20 e plataforma R$ 1,30: "${t.slice(0, 220)}"`);
      conferir(/Canal E2E/.test(t), 'a linha do canal aparece');
      const periodo = new Date().toISOString().slice(0, 7);
      const csv = await (await ctx.request.get(`${API}/admin/royalties/export.csv?period=${periodo}`, { headers: { 'X-Forwarded-For': `10.89.0.${++ipFalso}` } })).text();
      fs.writeFileSync(path.join(saida, '10-royalties.csv'), csv);
      conferir(/Bilhete de Cinema \(80% ao autor\)/.test(csv) && /Canal E2E;1;5\.20;1\.30/.test(csv), 'CSV traz o bloco "Bilhete de Cinema" com Canal E2E;1;5.20;1.30');
      conferir(pg.errosJs.length === 0, `sem erro de JavaScript (${pg.errosJs.join(' | ')})`);
      await ctx.close();
    },

    // 11. Conta: exportar e excluir
    async '11'() {
      const ctx = await novoContexto('leitor-a@lorflux.local', { viewport: { width: 1280, height: 900 } });
      const exp = await (await ctx.request.get(`${API}/account/me/export`, { headers: { 'X-Forwarded-For': `10.88.0.${++ipFalso}` } })).json();
      fs.writeFileSync(path.join(saida, '11-exportacao.json'), JSON.stringify(exp, null, 1));
      const b = exp.bilhetesDeCinema || [];
      conferir(b.length === 1 && b[0].seriesTitle === 'Obra Fechada E2E' && b[0].amountCents === 650 && b[0].status === 'ativo', `a exportação traz o bilhete (${JSON.stringify(b)})`);
      const del = await ctx.request.delete(`${API}/account/me`, { data: { password: SENHA }, headers: { 'X-Forwarded-For': `10.88.0.${++ipFalso}` } });
      conferir(del.ok(), `exclusão da conta: ${del.status()} ${del.ok() ? '' : await del.text()}`);
      const bl = await BilheteCinema.findOne({}).lean();
      conferir(bl && bl.userId === null && bl.amountCents === 650 && bl.status === 'ativo', `bilhete anonimizado (userId=${bl?.userId}) e mantido`);
      const adminCtx = await novoContexto('admin-e2e@lorflux.local');
      const periodo = new Date().toISOString().slice(0, 7);
      const rel = await (await adminCtx.request.get(`${API}/admin/royalties/report?period=${periodo}`, { headers: { 'X-Forwarded-For': `10.88.0.${++ipFalso}` } })).json();
      conferir(rel.bilhete?.totalCompras === 1 && rel.bilhete?.totalAutorCents === 520, `o repasse continua no relatório (${JSON.stringify({ c: rel.bilhete?.totalCompras, a: rel.bilhete?.totalAutorCents })})`);
      // o bilhete anônimo não dá acesso a ninguém
      const ctxB = await novoContexto('leitor-b@lorflux.local');
      const r = await ctxB.request.get(`${API}/content/episodes/${ep2._id}`, { headers: { 'X-Forwarded-For': `10.88.0.${++ipFalso}` } });
      conferir(r.status() === 403 || r.status() === 402 || r.status() === 401, `bilhete anônimo não libera o capítulo para outra conta (${r.status()})`);
      await ctx.close(); await adminCtx.close(); await ctxB.close();
    },
  };

  const ordem = (soPassos.length ? soPassos : Object.keys(passos).filter(k => /^\d+$/.test(k))).filter(p => passos[p]);
  for (const p of ordem) {
    console.log(`\n== Passo ${p}`);
    falhasDoPasso = [];
    let erro = null;
    try { await passos[p](); } catch (e) { erro = e; console.error('  ERRO:', e.message.split('\n')[0]); }
    resultados.push({ passo: p, passou: falhasDoPasso.length === 0 && !erro, falhas: falhasDoPasso, erro: erro ? erro.message.split('\n').slice(0, 6).join(' / ') : null });
  }

  fs.writeFileSync(path.join(saida, 'relatorio.json'), JSON.stringify({ quando: new Date().toISOString(), resultados }, null, 1));
  console.log('\n=== resumo ===');
  for (const r of resultados) console.log(`passo ${r.passo}: ${r.passou ? 'PASSOU' : 'FALHOU'}${r.erro ? ' (erro: ' + r.erro.slice(0, 200) + ')' : ''}${r.falhas.length ? ' [' + r.falhas.join(' ; ') + ']' : ''}`);
  await navegador.close();
  await vite.close();
  servidores.forEach(s => s.close());
  await mongoose.disconnect();
  await mongod.stop();
  process.exit(resultados.every(r => r.passou) ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
