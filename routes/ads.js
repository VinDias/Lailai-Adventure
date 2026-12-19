const express = require('express');
const router = express.Router();
const Ad = require('../models/Ad');
const verifyToken = require('../middlewares/verifyToken');
const requireAdmin = require('../middlewares/requireAdmin');
const logger = require('../utils/logger');
const pick = require('../utils/pick');

const AD_FIELDS = ['title', 'image_url', 'video_url', 'video_id', 'link_url', 'obra_id', 'capitulo_id', 'advertiser', 'tipo', 'formato', 'isActive', 'startsAt', 'endsAt'];
const TIPOS = ['terceiro', 'promocao'];
const FORMATOS = ['banner', 'tela_cheia'];
const FORMATO_INVALIDO = "formato deve ser 'banner' ou 'tela_cheia'.";
const BANNER_SEM_VIDEO = 'O Banner de Feed não toca vídeo: tire o vídeo ou escolha o formato Tela Cheia.';
const { parsePeriod } = require('../services/royaltyReportService');
const { buildAdsReport } = require('../services/adsReportService');
const anuncioVideo = require('../services/anuncioVideoService');
const destino = require('../services/anuncioDestinoService');

const preenchido = (v) => typeof v === 'string' && v.trim() !== '';

/** Erro com status (serviço do vídeo) vira resposta com o motivo; o resto, 500 com a mensagem genérica. */
function responderErro(res, err, contexto, generica) {
  if (err && err.status) {
    return res.status(err.status).json({ error: err.message, ...(err.problemas ? { problemas: err.problemas } : {}) });
  }
  logger.error(`[Ads] ${contexto}`, err);
  return res.status(500).json({ error: generica });
}

// ─── Fase 8, item 2: vídeo enviado no cadastro do anúncio ────────────────────
// O arquivo vai do navegador direto ao Bunny Stream; aqui só a autorização, o
// estado da conversão e o descarte do vídeo que não foi salvo. Regras (10 s,
// 9:16, 50 MB, formatos) em shared/regrasVideoAnuncio.mjs.

// POST /api/admin/ads/videos/autorizacao — { tamanho, tipo, nome, duracao?, largura?, altura? }
router.post('/videos/autorizacao', verifyToken, requireAdmin, async (req, res) => {
  try {
    const b = req.body || {};
    const autorizacao = await anuncioVideo.autorizarEnvio({
      tamanho: b.tamanho, tipo: typeof b.tipo === 'string' ? b.tipo : '', nome: typeof b.nome === 'string' ? b.nome : '',
      duracao: b.duracao, largura: b.largura, altura: b.altura, adminId: req.user.id,
    });
    res.json(autorizacao);
  } catch (err) {
    responderErro(res, err, 'POST /videos/autorizacao', 'Erro ao preparar o envio do vídeo.');
  }
});

// GET /api/admin/ads/videos/:videoId — estado da conversão (a tela pergunta enquanto converte)
router.get('/videos/:videoId', verifyToken, requireAdmin, async (req, res) => {
  try {
    const doc = await anuncioVideo.consultar(req.params.videoId);
    if (!doc) return res.status(404).json({ error: 'Vídeo não encontrado.' });
    const urls = anuncioVideo.urlsDoVideo(doc);
    res.json({ ...anuncioVideo.resumo(doc), video_url: urls?.video ?? null, capa_url: urls?.capa ?? null });
  } catch (err) {
    responderErro(res, err, 'GET /videos/:videoId', 'Erro ao consultar o vídeo.');
  }
});

// DELETE /api/admin/ads/videos/:videoId — vídeo enviado e não salvo (o admin trocou ou fechou o cadastro)
router.delete('/videos/:videoId', verifyToken, requireAdmin, async (req, res) => {
  try {
    res.json(await anuncioVideo.descartar(req.params.videoId));
  } catch (err) {
    responderErro(res, err, 'DELETE /videos/:videoId', 'Erro ao descartar o vídeo.');
  }
});

// ─── Projeto 805968: seletor de obra ou capítulo (botão "+" da URL de destino) ─

// GET /api/admin/ads/obras?q=&pagina= — busca das obras, 20 por página
router.get('/obras', verifyToken, requireAdmin, async (req, res) => {
  try {
    res.json(await destino.buscarObras({ q: req.query.q, pagina: req.query.pagina }));
  } catch (err) {
    responderErro(res, err, 'GET /obras', 'Erro ao buscar as obras.');
  }
});

// GET /api/admin/ads/obras/:id/capitulos?q=&pagina= — capítulos da obra, com busca
router.get('/obras/:id/capitulos', verifyToken, requireAdmin, async (req, res) => {
  try {
    res.json(await destino.capitulosDaObra(req.params.id, { q: req.query.q, pagina: req.query.pagina }));
  } catch (err) {
    responderErro(res, err, 'GET /obras/:id/capitulos', 'Erro ao buscar os capítulos.');
  }
});

// GET /api/admin/ads/relatorio?period=YYYY-MM — impressões e cliques do mês,
// separados em anúncios de terceiros e promoção das produções da Lorflux.
router.get('/relatorio', verifyToken, requireAdmin, async (req, res) => {
  try {
    const range = parsePeriod(req.query.period);
    if (!range) return res.status(400).json({ error: 'period deve estar no formato YYYY-MM.' });
    res.json({ period: req.query.period, ...(await buildAdsReport(range)) });
  } catch (err) {
    logger.error('[Ads] GET /relatorio', err);
    res.status(500).json({ error: 'Erro ao montar o relatório de anúncios.' });
  }
});

// GET /api/admin/ads — listar todos os anúncios (admin), com o estado do vídeo enviado
router.get('/', verifyToken, requireAdmin, async (req, res) => {
  try {
    const ads = await Ad.find().sort({ createdAt: -1 }).lean();
    res.json(await destino.anexarRotulos(await anuncioVideo.anexarAosAnunciosDoAdmin(ads)));
  } catch (err) {
    logger.error('[Ads] GET /', err);
    res.status(500).json({ error: 'Erro ao buscar anúncios.' });
  }
});

const SEM_MIDIA = 'Envie a imagem do anúncio ou um vídeo.';

// POST /api/admin/ads — criar anúncio (admin). Imagem OU vídeo enviado (fase 8).
router.post('/', verifyToken, requireAdmin, async (req, res) => {
  try {
    const { title, image_url, video_url, video_id, link_url, advertiser, tipo, formato, startsAt, endsAt } = req.body;
    if (!preenchido(title)) {
      return res.status(400).json({ error: 'Informe o título do anúncio.' });
    }
    if (tipo !== undefined && !TIPOS.includes(tipo)) {
      return res.status(400).json({ error: "tipo deve ser 'terceiro' ou 'promocao'." });
    }
    // Sem formato só passa o cadastro de uma aba aberta antes desta versão: o
    // anúncio fica como os antigos, até ser classificado.
    if (formato !== undefined && !FORMATOS.includes(formato)) {
      return res.status(400).json({ error: FORMATO_INVALIDO });
    }
    const comVideo = video_id !== undefined && video_id !== null && video_id !== '';
    if (formato === 'banner' && (comVideo || preenchido(video_url))) {
      return res.status(400).json({ error: BANNER_SEM_VIDEO });
    }
    if (comVideo) await anuncioVideo.conferirParaSalvar(video_id);
    if (!preenchido(image_url) && !comVideo) {
      return res.status(400).json({ error: SEM_MIDIA });
    }
    const interno = (await destino.validarDestino(req.body)) || {};

    const ad = await Ad.create({
      title, image_url: preenchido(image_url) ? image_url : undefined,
      // O vídeo enviado substitui o endereço antigo digitado.
      video_url: comVideo ? undefined : video_url,
      video_id: comVideo ? String(video_id).trim() : null,
      link_url, advertiser, tipo, formato, startsAt, endsAt,
      ...interno,
    });
    logger.info(`[Admin] Anúncio criado: ${title}${comVideo ? ` (vídeo ${ad.video_id})` : ''}`);
    // Com os nomes da obra e do capítulo, como a lista (a tela troca o item por esta resposta).
    const [comRotulo] = await destino.anexarRotulos([ad.toObject()]);
    res.status(201).json(comRotulo);
  } catch (err) {
    responderErro(res, err, 'POST /', 'Erro ao criar anúncio.');
  }
});

// PUT /api/admin/ads/:id — editar anúncio (admin). `video_id: null` tira o vídeo.
router.put('/:id', verifyToken, requireAdmin, async (req, res) => {
  try {
    if (req.body.tipo !== undefined && !TIPOS.includes(req.body.tipo)) {
      return res.status(400).json({ error: "tipo deve ser 'terceiro' ou 'promocao'." });
    }
    if (req.body.formato !== undefined && !FORMATOS.includes(req.body.formato)) {
      return res.status(400).json({ error: FORMATO_INVALIDO });
    }
    const atual = await Ad.findById(req.params.id).lean();
    if (!atual) return res.status(404).json({ error: 'Anúncio não encontrado.' });

    const mudancas = pick(req.body, AD_FIELDS);
    delete mudancas.obra_id; delete mudancas.capitulo_id;
    const interno = await destino.validarDestino(req.body, atual);
    if (interno) Object.assign(mudancas, interno);
    else if (atual.obra_id && preenchido(mudancas.link_url)) {
      return res.status(400).json({ error: destino.LINK_E_OBRA });
    }
    const unset = {};
    if ('video_id' in mudancas) {
      const novo = mudancas.video_id === null || mudancas.video_id === '' ? null : mudancas.video_id;
      // Vídeo novo: recusado e com erro não entram; trocando um que já toca, só pronto.
      if (novo !== null && novo !== atual.video_id) await anuncioVideo.conferirTroca(atual, novo);
      mudancas.video_id = novo === null ? null : String(novo).trim();
      // O vídeo enviado substitui o endereço antigo digitado.
      if (novo !== null) { delete mudancas.video_url; unset.video_url = 1; }
    }
    if ('title' in mudancas && !preenchido(mudancas.title)) {
      return res.status(400).json({ error: 'Informe o título do anúncio.' });
    }
    const imagemFinal = 'image_url' in mudancas ? mudancas.image_url : atual.image_url;
    const videoFinal = 'video_id' in mudancas ? mudancas.video_id : atual.video_id;
    if (!preenchido(imagemFinal) && !videoFinal) {
      return res.status(400).json({ error: SEM_MIDIA });
    }
    const enderecoFinal = unset.video_url ? '' : 'video_url' in mudancas ? mudancas.video_url : atual.video_url;
    if ((mudancas.formato ?? atual.formato) === 'banner' && (videoFinal || preenchido(enderecoFinal))) {
      return res.status(400).json({ error: BANNER_SEM_VIDEO });
    }

    const update = { $set: mudancas };
    if (Object.keys(unset).length > 0) update.$unset = unset;
    const ad = await Ad.findByIdAndUpdate(req.params.id, update, { new: true, runValidators: true });
    if (!ad) return res.status(404).json({ error: 'Anúncio não encontrado.' });

    // O vídeo que o anúncio deixou de usar sai do Bunny.
    if (atual.video_id && atual.video_id !== ad.video_id && !(await Ad.exists({ video_id: atual.video_id }))) {
      await anuncioVideo.apagar(atual.video_id).catch(e => logger.error(`[Ads] Vídeo antigo ${atual.video_id} não foi apagado`, e));
    }
    // Com os nomes da obra e do capítulo, como a lista: ligar e desligar troca o
    // item da lista por esta resposta, e sem eles a edição perdia o capítulo.
    const [comRotulo] = await destino.anexarRotulos([ad.toObject()]);
    res.json(comRotulo);
  } catch (err) {
    responderErro(res, err, 'PUT /:id', 'Erro ao atualizar anúncio.');
  }
});

// DELETE /api/admin/ads/:id — remover anúncio (admin); o vídeo enviado sai junto
router.delete('/:id', verifyToken, requireAdmin, async (req, res) => {
  try {
    const ad = await Ad.findByIdAndDelete(req.params.id);
    if (!ad) return res.status(404).json({ error: 'Anúncio não encontrado.' });
    if (ad.video_id && !(await Ad.exists({ video_id: ad.video_id }))) {
      await anuncioVideo.apagar(ad.video_id).catch(e => logger.error(`[Ads] Vídeo ${ad.video_id} do anúncio removido não foi apagado`, e));
    }
    res.json({ success: true });
  } catch (err) {
    logger.error('[Ads] DELETE /:id', err);
    res.status(500).json({ error: 'Erro ao remover anúncio.' });
  }
});

// POST /api/admin/ads/:id/impression — registrar impressão
router.post('/:id/impression', async (req, res) => {
  Ad.findByIdAndUpdate(req.params.id, { $inc: { impressions: 1 } })
    .exec()
    .catch(err => logger.error(`[Ads] Erro ao registrar impressão do anúncio ${req.params.id}`, err));
  // Telemetria de royalties: impressões válidas compõem o pool sugerido do mês.
  require('../services/engagementLogger').logEvent({
    type: 'ad_impression', adId: req.params.id,
    userId: req.user?.id, ip: req.ip, ua: req.headers['user-agent'],
  });
  res.json({ ok: true });
});

// POST /api/admin/ads/:id/click — registrar clique
router.post('/:id/click', async (req, res) => {
  Ad.findByIdAndUpdate(req.params.id, { $inc: { clicks: 1 } })
    .exec()
    .catch(err => logger.error(`[Ads] Erro ao registrar clique do anúncio ${req.params.id}`, err));
  require('../services/engagementLogger').logEvent({
    type: 'ad_click', adId: req.params.id,
    userId: req.user?.id, ip: req.ip, ua: req.headers['user-agent'],
  });
  res.json({ ok: true });
});

module.exports = router;
