/**
 * Portal do Ilustrador (Fase 5 Bloco 1). Nasceu na Task 3 só com o painel de
 * números — GET /meu-estudio (canais + contagens) e GET /resumo (as MESMAS
 * agregações de royalties que o admin vê, escopadas ao usuário). Task 4
 * acrescenta o CRUD de série/capítulo/painéis do dono do canal e a
 * submissão explícita ("Enviar para aprovação"); Task 6 acrescenta
 * mensagens — todas reaproveitando requireCanalDoUsuario abaixo.
 */
const express = require('express');
const router = express.Router();
const verifyToken = require('../middlewares/verifyToken');
const logger = require('../utils/logger');
const pick = require('../utils/pick');
const { responderCastError } = require('../utils/routeErrors');

const Channel = require('../models/Channel');
const Series = require('../models/Series');
const Episode = require('../models/Episode');
const MensagemPortal = require('../models/MensagemPortal');
const RoyaltyPeriod = require('../models/RoyaltyPeriod');
const { parsePeriod, periodoAtual, buildReport, buildSuperReaderSummary } = require('../services/royaltyReportService');
const { addPanels, setTranslationLayer } = require('../services/episodePanelService');
const RevisaoEpisodio = require('../models/RevisaoEpisodio');
const revisaoService = require('../services/revisaoEpisodioService');
const videoAutor = require('../services/videoAutorService');
const exclusaoAutor = require('../services/exclusaoAutorService');
const edicaoPublicada = require('../services/edicaoPublicadaService');

router.use(verifyToken);

/**
 * Guarda de dono, reutilizável pelas Tasks 4/6: exige que o usuário logado
 * seja ownerId de PELO MENOS UM canal ATIVO. 403 com mensagem clara — nunca
 * 404 (diferente do critério de "ver rascunho" de utils/ownership.js: aqui
 * não há segredo a esconder, só uma área que não existe pra quem não é
 * ilustrador). Anexa req.portalChannels (docs) e req.portalChannelIds
 * (string[]) para as rotas usarem sem reconsultar — Tasks 4/6 encadeiam
 * checagem adicional de posse do recurso específico (série/capítulo) em
 * cima disto.
 */
async function requireCanalDoUsuario(req, res, next) {
  try {
    const canais = await Channel.find({ ownerId: req.user.id, isActive: true }).lean();
    if (canais.length === 0) {
      return res.status(403).json({ error: 'Você não é dono de nenhum canal ativo — o Meu Estúdio é só para ilustradores vinculados a um canal.' });
    }
    req.portalChannels = canais;
    req.portalChannelIds = canais.map(c => String(c._id));
    next();
  } catch (err) {
    logger.error('[Portal] requireCanalDoUsuario', err);
    res.status(500).json({ error: 'Erro ao verificar seus canais.' });
  }
}

// GET /api/portal/meu-estudio — canais do usuário + contagens por canal
router.get('/meu-estudio', requireCanalDoUsuario, async (req, res) => {
  try {
    const canais = await Promise.all(req.portalChannels.map(async (canal) => {
      const seriesDoCanal = await Series.find({ channelId: canal._id }).select('_id isPublished submittedAt').lean();
      const seriesIds = seriesDoCanal.map(s => s._id);
      const seriesPendentes = seriesDoCanal.filter(s => s.submittedAt && !s.isPublished).length;

      const [episodiosPendentes, edicoesPendentes, edicoesDePublicado, mensagensNaoLidas] = await Promise.all([
        Episode.countDocuments({
          seriesId: { $in: seriesIds },
          submittedAt: { $ne: null },
          status: { $ne: 'published' },
        }),
        // Frente A, item 7: edição de episódio publicado que está na fila do
        // moderador também é coisa pendente de aprovação ('aprovando' é a
        // trava de segundos durante a aprovação).
        RevisaoEpisodio.countDocuments({
          seriesId: { $in: seriesIds },
          status: { $in: ['enviada', 'aprovando'] },
        }),
        // Fase 8, item 1: edição de obra no ar ou de capítulo de vídeo no ar
        // que está na fila também é coisa pendente de aprovação.
        edicaoPublicada.contarNaFila(seriesIds),
        // Thread vigente do usuário: canal + ownerUserId = ele mesmo (o
        // dono atual — troca de dono arquiva a thread anterior, T1), só
        // mensagens do editor, ainda não lidas nem arquivadas.
        MensagemPortal.countDocuments({
          canalId: canal._id,
          ownerUserId: req.user.id,
          autorTipo: 'editor',
          lidaEm: null,
          arquivadaEm: null,
        }),
      ]);

      return {
        channelId: canal._id,
        name: canal.name,
        avatar: canal.avatar ?? null,
        obras: seriesDoCanal.length,
        // "Pendentes de aprovação" = submittedAt preenchido e ainda não
        // publicado, somando séries e capítulos (spec), mais as edições de
        // episódio publicado que estão na fila.
        pendentes: seriesPendentes + episodiosPendentes + edicoesPendentes + edicoesDePublicado,
        mensagensNaoLidas,
      };
    }));

    res.json({ canais });
  } catch (err) {
    logger.error('[Portal] GET /meu-estudio', err);
    res.status(500).json({ error: 'Erro ao montar o Meu Estúdio.' });
  }
});

// GET /api/portal/resumo?period=YYYY-MM — painel de números, escopado aos
// canais ativos do usuário. Mês corrente: pontos/share do MESMO buildReport
// que o admin usa, NUNCA com R$ (o pool só é verdade no fechamento — decisão
// de contrato, não "melhorar" isso). Período fechado: breakdown do
// RoyaltyPeriod, com R$ (números já confirmados). Super Reader sempre por
// mês, escopado.
router.get('/resumo', requireCanalDoUsuario, async (req, res) => {
  try {
    const periodQuery = req.query.period;
    if (periodQuery !== undefined && parsePeriod(periodQuery) === null) {
      return res.status(400).json({ error: 'period deve estar no formato YYYY-MM.' });
    }

    const mesAtual = periodoAtual();
    const period = periodQuery || mesAtual;
    const isMesAtual = period === mesAtual;
    const canalIds = req.portalChannelIds;

    // Dropdown do frontend: períodos fechados em que algum canal do usuário
    // aparece no breakdown (fechado sem nenhum ponto do dono não entra —
    // não há nada a mostrar nele).
    const periodosFechadosDocs = await RoyaltyPeriod.find({ 'breakdown.channelId': { $in: canalIds } })
      .select('period')
      .sort({ period: -1 })
      .lean();
    const periodosFechadosDisponiveis = periodosFechadosDocs.map(p => p.period);

    let status;
    let canais;

    if (isMesAtual) {
      status = 'aberto';
      const range = parsePeriod(period);
      const report = await buildReport(range);
      canais = report.channels
        .filter(c => c.channelId && canalIds.includes(String(c.channelId)))
        .map(c => ({
          channelId: c.channelId,
          channelName: c.channelName,
          points: c.points,
          share: c.share,
          // SEM amount de propósito — mês corrente nunca mostra R$.
        }));
    } else {
      const fechado = await RoyaltyPeriod.findOne({ period }).lean();
      if (!fechado) {
        return res.status(404).json({ error: `Período ${period} não encontrado ou ainda não fechado.` });
      }
      status = 'fechado';
      canais = (fechado.breakdown || [])
        .filter(b => b.channelId && canalIds.includes(String(b.channelId)))
        .map(b => ({
          channelId: b.channelId,
          channelName: b.channelName,
          points: b.points,
          share: b.share,
          amount: b.amount,
        }));
    }

    const srSummary = await buildSuperReaderSummary(period);
    const superReader = {
      porCanal: srSummary.porCanal
        .filter(c => c.channelId && canalIds.includes(String(c.channelId)))
        .map(({ channelId, channelName, apoios, autorCents }) => ({ channelId, channelName, apoios, autorCents })),
    };

    res.json({ period, status, canais, superReader, periodosFechadosDisponiveis });
  } catch (err) {
    logger.error('[Portal] GET /resumo', err);
    res.status(500).json({ error: 'Erro ao montar o resumo.' });
  }
});

// GET /api/portal/series — lista as séries dos canais ATIVOS do usuário
// (rascunho, em análise ou publicada), mais recente primeiro. Nasceu na
// Task 9 (frontend): a aba Obras do portal precisa listar as próprias
// obras persistidas entre sessões — sem esta rota, o único jeito de saber
// o _id de uma série era tê-la acabado de criar na mesma sessão do
// navegador (POST /series devolve o doc, mas nada listava depois). Mesmo
// padrão de campos/lean de GET /meu-estudio acima e de GET /admin/
// aprovacoes (routes/adminPortal.js): select explícito, sem N+1. Episódios
// de cada série continuam vindo de GET /api/content/series/:id/episodes
// (já dono-aware desde a Task 2) — não duplicado aqui.
//
// `tags` ENTROU no select na Fase 5 Bloco 2, Task 6 — o form de edição do
// portal (PUT /series/:id, PORTAL_SERIES_FIELDS acima) precisa mostrar as
// tags atuais da obra para o autor editar, não só criar às cegas.
// tests/backend/portalCrud.test.js:906 (negativo do .select()) foi
// re-pinado: translations continua FORA (detalhe da tradução automática,
// sem uso na aba Obras), tags passa a ser esperado no shape.
router.get('/series', requireCanalDoUsuario, async (req, res) => {
  try {
    const series = await Series.find({ channelId: { $in: req.portalChannelIds } })
      .select('title description cover_image coverByLang content_type isPublished submittedAt content_rating_sugerida tags channelId createdAt')
      .sort({ createdAt: -1 })
      .lean();
    res.json({ series });
  } catch (err) {
    logger.error('[Portal] GET /series', err);
    res.status(500).json({ error: 'Erro ao listar suas séries.' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// CRUD do portal + submissão (Task 4). Toda rota abaixo já passa por
// verifyToken (router.use no topo) + requireCanalDoUsuario. Ownership do
// recurso ESPECÍFICO (série/episódio) é checado aqui em cima de
// req.portalChannelIds — mesmo critério 404 (nunca 403) de utils/ownership.js:
// A não deve conseguir distinguir "não existe" de "é de B".
// ═══════════════════════════════════════════════════════════════════════════

// Campos que o formulário do portal pode escrever numa série — NUNCA por
// spread do body. content_type/isPublished/genre ficam de fora de propósito
// (pinados/reservados ao Master — ver rotas abaixo e a spec, "Formulários do
// portal"/"Upload do ilustrador"). content_rating (a classificação OFICIAL)
// também fica de fora — só o Master define (routes/content.js SERIES_FIELDS
// e a Fila de Aprovação em routes/adminPortal.js).
//
// `tags` ENTROU aqui na Fase 5 Bloco 2, Task 6 — INVERSÃO DELIBERADA do
// contrato do Bloco 1 (spec rev.3, "Tags no portal/admin"): o autor agora
// escolhe até 8 tags do vocabulário fechado (validação no schema —
// models/Series.js validateTags) que representam a obra de verdade; o
// Master corrige na fila/admin. tests/backend/portalCrud.test.js:125/241
// foram re-pinados para essa distinção (tags aceitas; content_type/
// isPublished/genre SEGUEM ignorados).
const PORTAL_SERIES_FIELDS = ['title', 'description', 'cover_image', 'content_rating_sugerida', 'tags'];
// thumbnail: URL do storage (upload real é T5); status/bunnyVideoId/vídeo
// NUNCA aceitos por aqui — o episódio do portal nasce sempre 'draft'.
const PORTAL_EPISODE_FIELDS = ['title', 'description', 'episode_number', 'thumbnail'];

/**
 * Resolve uma série pertencente a um dos canais ATIVOS do usuário logado, ou
 * `null` se ela não existir ou for de outro dono. Quem chama trata `null`
 * como 404 — nunca confirma a existência do recurso alheio.
 */
async function serieDoDono(seriesId, portalChannelIds) {
  const series = await Series.findById(seriesId);
  if (!series || !series.channelId || !portalChannelIds.includes(String(series.channelId))) {
    return null;
  }
  return series;
}

/**
 * Mesmo critério de serieDoDono, para um episódio: resolve o episódio E a
 * série (pra checar o canal) numa só chamada — as rotas de painéis/enviar
 * precisam das duas.
 */
async function episodioDoDono(episodeId, portalChannelIds) {
  const episode = await Episode.findById(episodeId);
  if (!episode) return null;
  const series = await Series.findById(episode.seriesId).select('title content_type channelId isPublished submittedAt').lean();
  if (!series || !series.channelId || !portalChannelIds.includes(String(series.channelId))) {
    return null;
  }
  return { episode, series };
}

// POST /api/portal/series — cria série DRAFT no canal do usuário.
// content_type: até a frente A era PINADO em 'hiqua'. Desde o item 9 (Fase 7)
// o autor escolhe o tipo NA CRIAÇÃO: 'hiqua' (padrão, quando não vem),
// 'vcine' (V-Show) ou 'hqcine' (Anicom); qualquer outro valor é 400. Depois de
// criada a obra o tipo não muda (o PUT continua ignorando content_type).
// isPublished: false forçado; sem genre (o Master preenche na aprovação, T1).
// `tags` (até 8 do vocabulário fechado) ENTRA aqui desde o Bloco 2, Task 6 —
// ver PORTAL_SERIES_FIELDS acima.
router.post('/series', requireCanalDoUsuario, async (req, res) => {
  try {
    const dados = pick(req.body, PORTAL_SERIES_FIELDS);
    if (!dados.title || !String(dados.title).trim()) {
      return res.status(400).json({ error: 'title é obrigatório.' });
    }

    const tipoPedido = req.body.content_type;
    if (tipoPedido !== undefined && tipoPedido !== null && tipoPedido !== '' && !videoAutor.TIPOS_DO_PORTAL.includes(tipoPedido)) {
      return res.status(400).json({ error: 'Tipo de obra inválido. Use hiqua (Hi-Qua), vcine (V-Show) ou hqcine (Anicom).' });
    }
    const contentType = tipoPedido || 'hiqua';

    // channelId: obrigatório só quando o dono tem mais de um canal ativo —
    // com um só, o default é óbvio e o form nem precisa perguntar.
    let channelId;
    if (req.portalChannelIds.length === 1) {
      channelId = req.portalChannelIds[0];
    } else {
      const bodyChannelId = req.body.channelId;
      if (!bodyChannelId || !req.portalChannelIds.includes(String(bodyChannelId))) {
        return res.status(400).json({ error: 'channelId é obrigatório (você tem mais de um canal) e deve ser um dos seus canais ativos.' });
      }
      channelId = bodyChannelId;
    }

    // Tradução automática de descrição — mesmo caminho não-crítico do POST
    // admin (buildTranslationsSafe): falha não impede o save. Sem genre aqui
    // (a série do portal nasce sem ele) — nada a traduzir nesse campo ainda.
    const translationService = require('../services/translationService');
    const translations = await translationService.buildTranslationsSafe(
      { description: dados.description }, `série "${dados.title}" (portal)`
    );

    const series = await Series.create({
      ...dados,
      channelId,
      content_type: contentType, // conferido acima: só os 3 tipos do portal
      isPublished: false,        // PINADO — depois do spread, vence o body
      ...(translations ? { translations } : {}),
    });

    logger.info(`[Portal] Série criada: ${series.title} (canal ${channelId})`);
    res.status(201).json(series);
  } catch (err) {
    if (err.name === 'ValidationError') {
      return res.status(400).json({ error: err.message });
    }
    logger.error('[Portal] POST /series', err);
    res.status(500).json({ error: 'Erro ao criar série.' });
  }
});

// PUT /api/portal/series/:id — edita a própria série, só em rascunho NÃO
// submetido (isPublished: false e submittedAt: null). Publicada ou já
// submetida: 403 com mensagem clara — o ilustrador pede ajuste pela thread
// (Task 6), não edita ao vivo.
router.put('/series/:id', requireCanalDoUsuario, async (req, res) => {
  try {
    const series = await serieDoDono(req.params.id, req.portalChannelIds);
    if (!series) return res.status(404).json({ error: 'Série não encontrada.' });

    if (series.isPublished || series.submittedAt) {
      return res.status(403).json({ error: 'Só é possível editar uma série em rascunho, antes de enviar para aprovação.' });
    }

    const updates = pick(req.body, PORTAL_SERIES_FIELDS);
    if ('title' in updates && !String(updates.title).trim()) {
      return res.status(400).json({ error: 'title não pode ficar vazio.' });
    }

    if ('description' in updates) {
      const translationService = require('../services/translationService');
      const translations = await translationService.buildTranslationsSafe(
        { description: updates.description }, `série ${series._id} (portal)`
      );
      if (translations) updates.translations = translations;
    }

    Object.assign(series, updates);
    await series.save();
    res.json(series);
  } catch (err) {
    if (err.name === 'ValidationError') {
      return res.status(400).json({ error: err.message });
    }
    if (responderCastError(err, res, 'Série não encontrada.')) return;
    logger.error('[Portal] PUT /series/:id', err);
    res.status(500).json({ error: 'Erro ao atualizar série.' });
  }
});

// POST /api/portal/series/:id/episodios — cria episódio DRAFT (status
// forçado) na própria série, draft OU publicada (capítulo novo em obra no ar
// é o fluxo normal: nasce draft e só vai ao ar via aprovação, T2 garante a
// invisibilidade até lá).
router.post('/series/:id/episodios', requireCanalDoUsuario, async (req, res) => {
  try {
    const series = await serieDoDono(req.params.id, req.portalChannelIds);
    if (!series) return res.status(404).json({ error: 'Série não encontrada.' });

    const dados = pick(req.body, PORTAL_EPISODE_FIELDS);
    if (!dados.title || !String(dados.title).trim()) {
      return res.status(400).json({ error: 'title é obrigatório.' });
    }
    if (dados.episode_number === undefined || dados.episode_number === null || dados.episode_number === '') {
      return res.status(400).json({ error: 'episode_number é obrigatório.' });
    }

    // episode_number duplicado na MESMA série → 400 (Fase 5 Bloco 2, Task 8
    // — higiene do Bloco 1). Validação NA ROTA, não índice único no schema:
    // séries antigas podem já ter duplicatas de antes desta task, e um
    // índice único quebraria a LEITURA delas. Mesma checagem do lado admin
    // (routes/content.js POST /episodes).
    const jaExiste = await Episode.exists({ seriesId: series._id, episode_number: dados.episode_number });
    if (jaExiste) {
      return res.status(400).json({ error: `Já existe um episódio com o número ${dados.episode_number} nesta série.` });
    }

    const translationService = require('../services/translationService');
    const translations = await translationService.buildTranslationsSafe(
      { description: dados.description }, `episódio "${dados.title}" (portal)`
    );

    const episode = await Episode.create({
      ...dados,
      seriesId: series._id,
      status: 'draft', // PINADO — allowlist nem aceita status do body, reforça aqui
      ...(translations ? { translations } : {}),
    });

    logger.info(`[Portal] Episódio criado: ${episode.title} (série ${series._id})`);
    res.status(201).json(episode);
  } catch (err) {
    if (err.name === 'ValidationError') {
      return res.status(400).json({ error: err.message });
    }
    if (responderCastError(err, res, 'Série não encontrada.')) return;
    logger.error('[Portal] POST /series/:id/episodios', err);
    res.status(500).json({ error: 'Erro ao criar episódio.' });
  }
});

// POST /api/portal/episodios/:id/paineis — grava painéis no episódio draft
// do dono. Reusa services/episodePanelService.addPanels — MESMA função da
// rota admin (POST /api/content/episodes/:id/panels), então o payload aceita
// translationLayers de graça, sem duplicar validação divergente.
router.post('/episodios/:id/paineis', requireCanalDoUsuario, async (req, res) => {
  try {
    const achado = await episodioDoDono(req.params.id, req.portalChannelIds);
    if (!achado) return res.status(404).json({ error: 'Episódio não encontrado.' });

    if (achado.episode.status !== 'draft') {
      return res.status(403).json({ error: 'Só é possível adicionar painéis a um episódio em rascunho.' });
    }
    // Obra de vídeo (V-Show, Anicom; item 9): o episódio recebe vídeo, não painéis.
    if (videoAutor.ehObraDeVideo(achado.series)) {
      return res.status(400).json({ error: 'Esta obra é de vídeo: envie o vídeo do episódio, não painéis.' });
    }
    // Submetido ainda tem status 'draft' — sem este check, o ilustrador
    // anexaria o painel N+1 ENQUANTO o Master revisa, e ele iria ao ar sem
    // revisão na aprovação. Devolvido (submittedAt limpo) volta a aceitar.
    if (achado.episode.submittedAt) {
      return res.status(403).json({ error: 'Episódio em análise não pode receber painéis. Aguarde a aprovação ou a devolução.' });
    }

    const episode = await addPanels(req.params.id, req.body.panels);
    res.json({ success: true, panelCount: episode.panels.length, episode });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    if (responderCastError(err, res, 'Episódio não encontrado.')) return;
    logger.error('[Portal] POST /episodios/:id/paineis', err);
    res.status(500).json({ error: 'Erro ao adicionar painéis.' });
  }
});

// PUT /api/portal/episodios/:id/paineis/:indice/traducoes — grava a camada de
// idioma de um painel do episódio em rascunho do dono (pedido do cliente em
// 17/09/2026: o upload dos diálogos precisa existir onde o autor sobe o
// capítulo). Mesmas guardas dos painéis: só rascunho NÃO submetido, senão o
// autor trocaria o texto de uma obra que o Master já aprovou. Em capítulo
// publicado, quem mexe é o Master (routes/content.js, mesma regra da spec do
// Bloco 1). Reusa services/episodePanelService.setTranslationLayer.
router.put('/episodios/:id/paineis/:indice/traducoes', requireCanalDoUsuario, async (req, res) => {
  try {
    const achado = await episodioDoDono(req.params.id, req.portalChannelIds);
    if (!achado) return res.status(404).json({ error: 'Episódio não encontrado.' });

    if (achado.episode.status !== 'draft') {
      return res.status(403).json({ error: 'Só é possível editar os diálogos de um episódio em rascunho.' });
    }
    if (achado.episode.submittedAt) {
      return res.status(403).json({ error: 'Episódio em análise não pode receber diálogos. Aguarde a aprovação ou a devolução.' });
    }

    const indice = Number.parseInt(req.params.indice, 10);
    if (!Number.isInteger(indice) || indice < 0) {
      return res.status(400).json({ error: 'Índice de painel inválido.' });
    }

    const painel = await setTranslationLayer(req.params.id, indice, req.body.language, req.body.imageUrl, req.body.panelId);
    res.json({ success: true, panel: painel });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    if (responderCastError(err, res, 'Episódio não encontrado.')) return;
    logger.error('[Portal] PUT /episodios/:id/paineis/:indice/traducoes', err);
    res.status(500).json({ error: 'Erro ao gravar a camada de idioma.' });
  }
});
// POST /api/portal/series/:id/enviar — marca submittedAt na série draft não
// submetida do dono. Validações mínimas: capa presente + ao menos um
// episódio COM PAINÉIS, em qualquer estado (senão 400 com o que falta).
router.post('/series/:id/enviar', requireCanalDoUsuario, async (req, res) => {
  try {
    const series = await serieDoDono(req.params.id, req.portalChannelIds);
    if (!series) return res.status(404).json({ error: 'Série não encontrada.' });

    if (series.isPublished) {
      return res.status(400).json({ error: 'Série já publicada — não é possível enviar para aprovação de novo.' });
    }
    if (series.submittedAt) {
      return res.status(400).json({ error: 'Série já enviada para aprovação — aguarde a revisão do editor.' });
    }

    const faltando = [];
    if (!series.cover_image) faltando.push('capa');

    // Qualquer episódio com painéis serve — NÃO só rascunho. Uma obra removida
    // pela curadoria (Bloco 3) volta para {isPublished:false, submittedAt:null}
    // com os capítulos ainda `status:'published'` (routes/adminCuradoria.js só
    // mexe na série). Exigir rascunho aqui obrigava o autor a criar um capítulo
    // novo só para destravar o reenvio, contra a promessa de que ele pode
    // corrigir e reenviar. O que protege a fila de obra vazia é existir painel,
    // não o estado do capítulo.
    if (videoAutor.ehObraDeVideo(series)) {
      // Frente A, item 10: obra de V-Show ou Anicom. O que protege a fila de
      // obra vazia é existir um episódio com o vídeo PRONTO (o do autor,
      // processado; ou um que já tem endereço, de obra removida pela
      // curadoria e reenviada).
      const episodioComVideo = await Episode.exists({
        seriesId: series._id,
        $or: [{ 'videoEnvio.estado': 'pronto' }, { video_url: { $nin: [null, ''] } }],
      });
      if (!episodioComVideo) faltando.push('ao menos um episódio com o vídeo pronto');
    } else {
      const episodioComPainel = await Episode.exists({
        seriesId: series._id,
        'panels.0': { $exists: true },
      });
      if (!episodioComPainel) faltando.push('ao menos um episódio com painéis');
    }

    if (faltando.length > 0) {
      return res.status(400).json({ error: `Não é possível enviar para aprovação: falta ${faltando.join(' e ')}.` });
    }

    series.submittedAt = new Date();
    await series.save();
    res.json(series);
  } catch (err) {
    if (responderCastError(err, res, 'Série não encontrada.')) return;
    logger.error('[Portal] POST /series/:id/enviar', err);
    res.status(500).json({ error: 'Erro ao enviar série para aprovação.' });
  }
});

// POST /api/portal/episodios/:id/enviar — marca submittedAt no episódio
// draft do dono. Exige ≥1 painel. Fallback do thumbnail MATERIALIZA aqui: se
// o episódio não tem thumbnail, vira a imagem do 1º painel (spec,
// "Formulários do portal").
//
// Regra série×episódio (submissão é SEPARADA — spec): um episódio avulso só
// pode ser enviado quando a série já está publicada OU já foi submetida
// (submittedAt preenchido) — nesses dois casos a obra já tem existência
// reconhecida pelo editor. Enviar a SÉRIE NÃO envia implicitamente os
// episódios draft dela (cada um precisa do próprio "Enviar"); o que a
// submissão da série destrava é justamente ISSO — poder enviar os episódios
// draft dela em seguida, e os dois aparecerem juntos na Fila de Aprovação
// (T7). Série ainda 100% rascunho (nunca publicada, nunca submetida): 400
// orientando a enviar a série primeiro.
router.post('/episodios/:id/enviar', requireCanalDoUsuario, async (req, res) => {
  try {
    const achado = await episodioDoDono(req.params.id, req.portalChannelIds);
    if (!achado) return res.status(404).json({ error: 'Episódio não encontrado.' });
    const { episode, series } = achado;

    if (episode.status !== 'draft') {
      return res.status(400).json({ error: 'Só é possível enviar para aprovação um episódio em rascunho.' });
    }
    if (episode.submittedAt) {
      return res.status(400).json({ error: 'Episódio já enviado para aprovação — aguarde a revisão do editor.' });
    }
    // Frente A, item 10: episódio de obra de vídeo vai para a fila com o
    // vídeo PRONTO. Pronto, vai NA HORA: a espera pela validade da
    // autorização de envio saiu em 27/11/2026 (o cliente leu como erro). Se o
    // vídeo mudar no Bunny depois, o episódio sai da fila
    // (services/videoAutorService.js, aplicarStatusDoBunny).
    const deVideo = videoAutor.ehObraDeVideo(series);
    if (deVideo) {
      if (!videoAutor.temVideoPronto(episode)) {
        return res.status(400).json({ error: 'Envie o vídeo do episódio e espere ele ficar pronto antes de enviar para aprovação.' });
      }
    } else if (!episode.panels || episode.panels.length === 0) {
      return res.status(400).json({ error: 'Adicione ao menos um painel antes de enviar para aprovação.' });
    }
    if (!series.isPublished && !series.submittedAt) {
      return res.status(400).json({
        error: 'A série deste episódio ainda não foi enviada para aprovação — envie a série primeiro; depois volte aqui para enviar o episódio.',
      });
    }

    if (!episode.thumbnail && !deVideo) {
      episode.thumbnail = episode.panels[0].image_url;
    }
    episode.submittedAt = new Date();
    await episode.save();
    res.json(episode);
  } catch (err) {
    if (responderCastError(err, res, 'Episódio não encontrado.')) return;
    logger.error('[Portal] POST /episodios/:id/enviar', err);
    res.status(500).json({ error: 'Erro ao enviar episódio para aprovação.' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// Vídeo do episódio de V-Show e Anicom, enviado pelo autor (Fase 7, frente A,
// item 9). O arquivo vai do navegador direto ao Bunny Stream (TUS); aqui o
// dono pede a autorização de curta duração e acompanha o estado do vídeo.
// Regras em services/videoAutorService.js. Vídeo pronto NÃO publica: o
// episódio segue rascunho até a aprovação na fila (risco R9).
// ═══════════════════════════════════════════════════════════════════════════

// POST /api/portal/episodios/:id/video/autorizacao — só o dono do canal da
// obra (outro autor: 404; quem não tem canal, inclusive admin: 403 da guarda
// do portal). Body opcional: { tamanho (bytes), tipo (MIME), renovar }.
// Devolve o que o navegador precisa para o envio TUS: endpoint, id do vídeo,
// id da biblioteca, validade e assinatura. A chave da biblioteca não sai do
// servidor.
router.post('/episodios/:id/video/autorizacao', requireCanalDoUsuario, async (req, res) => {
  try {
    const achado = await episodioDoDono(req.params.id, req.portalChannelIds);
    if (!achado) return res.status(404).json({ error: 'Episódio não encontrado.' });
    const autorizacao = await videoAutor.autorizarEnvio({
      episode: achado.episode,
      series: achado.series,
      tamanho: req.body?.tamanho,
      tipo: req.body?.tipo,
      renovar: req.body?.renovar === true,
    });
    logger.info(`[Portal] Autorização de envio de vídeo: episódio ${achado.episode._id}, vídeo ${autorizacao.videoId}`);
    res.json(autorizacao);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    if (responderCastError(err, res, 'Episódio não encontrado.')) return;
    logger.error('[Portal] POST /episodios/:id/video/autorizacao', err);
    res.status(500).json({ error: 'Erro ao preparar o envio do vídeo.' });
  }
});

// GET /api/portal/episodios/:id/video — estado do vídeo do episódio do dono:
// sem-video | enviando | processando | pronto | erro. É o que o Meu Estúdio
// consulta para avisar "vídeo pronto".
router.get('/episodios/:id/video', requireCanalDoUsuario, async (req, res) => {
  try {
    const achado = await episodioDoDono(req.params.id, req.portalChannelIds);
    if (!achado) return res.status(404).json({ error: 'Episódio não encontrado.' });
    res.json(await videoAutor.consultarEstado(achado.episode));
  } catch (err) {
    if (responderCastError(err, res, 'Episódio não encontrado.')) return;
    logger.error('[Portal] GET /episodios/:id/video', err);
    res.status(500).json({ error: 'Erro ao consultar o vídeo.' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// Edição de episódio PUBLICADO com aprovação (Fase 7, frente A, item 7).
// As mudanças do autor (grade de painéis e reenvio da pasta) ficam numa
// revisão (models/RevisaoEpisodio.js); o episódio no ar não muda até o
// moderador aprovar. Aqui: o autor vê as revisões das obras dele, envia para
// aprovação e desiste. Regras em services/revisaoEpisodioService.js.
// ═══════════════════════════════════════════════════════════════════════════

// GET /api/portal/series/:id/revisoes — as edições em andamento dos episódios
// da própria série (sem os painéis): estado, data de envio e o motivo da
// última devolução, que é o que o Meu Estúdio mostra em cada capítulo.
router.get('/series/:id/revisoes', requireCanalDoUsuario, async (req, res) => {
  try {
    const series = await serieDoDono(req.params.id, req.portalChannelIds);
    if (!series) return res.status(404).json({ error: 'Série não encontrada.' });
    const revisoes = await RevisaoEpisodio.find({ seriesId: series._id })
      .select('status submittedAt devolucao updatedAt panels._id')
      .lean();
    res.json({ revisoes: revisoes.map(revisaoService.resumo) });
  } catch (err) {
    if (responderCastError(err, res, 'Série não encontrada.')) return;
    logger.error('[Portal] GET /series/:id/revisoes', err);
    res.status(500).json({ error: 'Erro ao listar as edições.' });
  }
});

// POST /api/portal/episodios/:id/revisao/enviar — manda a edição do episódio
// publicado para a fila do moderador. A partir daqui o autor não mexe mais
// nela até a aprovação ou a devolução.
router.post('/episodios/:id/revisao/enviar', requireCanalDoUsuario, async (req, res) => {
  try {
    const achado = await episodioDoDono(req.params.id, req.portalChannelIds);
    if (!achado) return res.status(404).json({ error: 'Episódio não encontrado.' });
    if (achado.episode.status !== 'published') {
      return res.status(400).json({ error: 'Só episódio publicado tem edição para aprovar. Rascunho se envia pelo "Enviar para aprovação".' });
    }
    res.json({ revisao: await revisaoService.enviarParaAprovacao(achado.episode._id) });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    if (responderCastError(err, res, 'Episódio não encontrado.')) return;
    logger.error('[Portal] POST /episodios/:id/revisao/enviar', err);
    res.status(500).json({ error: 'Erro ao enviar a edição para aprovação.' });
  }
});

// DELETE /api/portal/episodios/:id/revisao — o autor desiste da edição (só
// enquanto não enviou). O episódio no ar continua como está; os arquivos que
// só a edição usava saem do Bunny.
router.delete('/episodios/:id/revisao', requireCanalDoUsuario, async (req, res) => {
  try {
    const achado = await episodioDoDono(req.params.id, req.portalChannelIds);
    if (!achado) return res.status(404).json({ error: 'Episódio não encontrado.' });
    res.json(await revisaoService.descartar(achado.episode._id));
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    if (responderCastError(err, res, 'Episódio não encontrado.')) return;
    logger.error('[Portal] DELETE /episodios/:id/revisao', err);
    res.status(500).json({ error: 'Erro ao descartar a edição.' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// Edição de obra NO AR e de capítulo NO AR de obra de vídeo, com aprovação
// (Fase 8, item 1). As mudanças ficam na edição pendente
// (models/EdicaoPublicada.js); o que está no ar não muda até o moderador
// aprovar (combinado com o cliente em 11/12/2026). Regras em
// services/edicaoPublicadaService.js. Capas e legendas por idioma da edição
// passam pelas rotas de sempre (/api/midia-idioma), que desviam para a
// edição quando o alvo está no ar.
//
//  GET    /api/portal/series/:id/edicoes          edições da obra e dos capítulos dela
//  PUT    /api/portal/edicoes/:alvo/:id           { title?, description? }  (alvo: obras | episodios)
//  PUT    /api/portal/edicoes/:alvo/:id/capa      multipart, campo "arquivo" (JPEG/PNG)
//  DELETE /api/portal/edicoes/:alvo/:id/capa      desfaz a capa nova
//  POST   /api/portal/edicoes/:alvo/:id/enviar    manda para a Fila de Aprovação
//  DELETE /api/portal/edicoes/:alvo/:id           descarta a edição
// ═══════════════════════════════════════════════════════════════════════════

const multer = require('multer');
const umaCapa = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 3 },
}).single('arquivo');

function comCapa(req, res, next) {
  umaCapa(req, res, (err) => {
    if (!err) return next();
    const grande = err.code === 'LIMIT_FILE_SIZE';
    res.status(grande ? 413 : 400).json({ error: grande ? 'Capa grande demais (máximo de 5 MB).' : err.message });
  });
}

function erroDaEdicao(status, mensagem) {
  const e = new Error(mensagem);
  e.status = status;
  return e;
}

/**
 * Obra ou capítulo do dono, no ar, que usa a edição com aprovação. Descartar
 * vale mesmo se o alvo saiu do ar depois (`exigirNoAr: false`): a edição não
 * fica presa.
 */
async function alvoDaEdicao(req, { exigirNoAr = true } = {}) {
  const { alvo, id } = req.params;
  if (alvo === 'obras') {
    const series = await serieDoDono(id, req.portalChannelIds);
    if (!series) throw erroDaEdicao(404, 'Obra não encontrada.');
    if (exigirNoAr && !series.isPublished) {
      throw erroDaEdicao(400, 'Esta obra ainda não está no ar. Em rascunho, edite direto; enviada para aprovação, aguarde a revisão.');
    }
    const doc = series.toObject();
    return { alvo: 'obra', doc, series: doc };
  }
  if (alvo === 'episodios') {
    const achado = await episodioDoDono(id, req.portalChannelIds);
    if (!achado) throw erroDaEdicao(404, 'Capítulo não encontrado.');
    const doc = achado.episode.toObject();
    if (exigirNoAr && doc.status !== 'published') throw erroDaEdicao(400, 'Este capítulo ainda não está no ar. Em rascunho, edite direto.');
    if (!edicaoPublicada.episodioUsaEdicao(achado.series)) {
      throw erroDaEdicao(400, 'Capítulo de quadrinhos no ar se edita pela grade de painéis.');
    }
    return { alvo: 'episodio', doc, series: achado.series };
  }
  throw erroDaEdicao(404, 'Não encontrado.');
}

function responderErroDaEdicao(res, err, contexto) {
  if (err.status) return res.status(err.status).json({ error: err.message });
  if (responderCastError(err, res, 'Não encontrado.')) return;
  logger.error(`[Portal] ${contexto}`, err);
  res.status(500).json({ error: 'Erro ao tratar a edição.' });
}

router.get('/series/:id/edicoes', requireCanalDoUsuario, async (req, res) => {
  try {
    const series = await serieDoDono(req.params.id, req.portalChannelIds);
    if (!series) return res.status(404).json({ error: 'Série não encontrada.' });
    res.json({ edicoes: await edicaoPublicada.listarDaObra(series._id) });
  } catch (err) {
    responderErroDaEdicao(res, err, 'GET /series/:id/edicoes');
  }
});

router.put('/edicoes/:alvo/:id', requireCanalDoUsuario, async (req, res) => {
  try {
    const a = await alvoDaEdicao(req);
    const campos = {};
    if (req.body && 'title' in req.body) campos.title = req.body.title;
    if (req.body && 'description' in req.body) campos.description = req.body.description;
    res.json({ edicao: await edicaoPublicada.salvarTexto({ ...a, user: req.user, campos }) });
  } catch (err) {
    responderErroDaEdicao(res, err, 'PUT /edicoes/:alvo/:id');
  }
});

router.put('/edicoes/:alvo/:id/capa', requireCanalDoUsuario, comCapa, async (req, res) => {
  try {
    const a = await alvoDaEdicao(req);
    res.json({ edicao: await edicaoPublicada.salvarCapaPrincipal({ ...a, user: req.user, buffer: req.file?.buffer }) });
  } catch (err) {
    responderErroDaEdicao(res, err, 'PUT /edicoes/:alvo/:id/capa');
  }
});

router.delete('/edicoes/:alvo/:id/capa', requireCanalDoUsuario, async (req, res) => {
  try {
    const a = await alvoDaEdicao(req);
    res.json({ edicao: await edicaoPublicada.desfazerCapaPrincipal(a) });
  } catch (err) {
    responderErroDaEdicao(res, err, 'DELETE /edicoes/:alvo/:id/capa');
  }
});

router.post('/edicoes/:alvo/:id/enviar', requireCanalDoUsuario, async (req, res) => {
  try {
    const a = await alvoDaEdicao(req);
    res.json({ edicao: await edicaoPublicada.enviar(a) });
  } catch (err) {
    responderErroDaEdicao(res, err, 'POST /edicoes/:alvo/:id/enviar');
  }
});

router.delete('/edicoes/:alvo/:id', requireCanalDoUsuario, async (req, res) => {
  try {
    const a = await alvoDaEdicao(req, { exigirNoAr: false });
    res.json(await edicaoPublicada.descartar(a));
  } catch (err) {
    responderErroDaEdicao(res, err, 'DELETE /edicoes/:alvo/:id');
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// Excluir capítulo e obra pelo autor (retorno do cliente em 27/11/2026).
// Regras em services/exclusaoAutorService.js: só o dono (o resto é 404);
// rascunho, enviado e devolvido saem direto; PUBLICADO exige o título no
// corpo (`confirmacao`); os arquivos que só o excluído usava saem do Bunny; a
// exclusão fica no AdminLog com quem fez.
// ═══════════════════════════════════════════════════════════════════════════

// DELETE /api/portal/episodios/:id — body opcional { confirmacao: título }
router.delete('/episodios/:id', requireCanalDoUsuario, async (req, res) => {
  try {
    const achado = await episodioDoDono(req.params.id, req.portalChannelIds);
    if (!achado) return res.status(404).json({ error: 'Episódio não encontrado.' });
    res.json(await exclusaoAutor.excluirEpisodio({
      user: req.user, episode: achado.episode, series: achado.series, confirmacao: req.body?.confirmacao,
    }));
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message, ...(err.exigeConfirmacao ? { exigeConfirmacao: true } : {}) });
    if (responderCastError(err, res, 'Episódio não encontrado.')) return;
    logger.error('[Portal] DELETE /episodios/:id', err);
    res.status(500).json({ error: 'Erro ao excluir o capítulo.' });
  }
});

// DELETE /api/portal/series/:id — body opcional { confirmacao: título }.
// Exclui a obra e todos os capítulos dela.
router.delete('/series/:id', requireCanalDoUsuario, async (req, res) => {
  try {
    const series = await serieDoDono(req.params.id, req.portalChannelIds);
    if (!series) return res.status(404).json({ error: 'Série não encontrada.' });
    res.json(await exclusaoAutor.excluirObra({ user: req.user, series, confirmacao: req.body?.confirmacao }));
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message, ...(err.exigeConfirmacao ? { exigeConfirmacao: true } : {}) });
    if (responderCastError(err, res, 'Série não encontrada.')) return;
    logger.error('[Portal] DELETE /series/:id', err);
    res.status(500).json({ error: 'Erro ao excluir a obra.' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// Mensagens editor<->ilustrador (Task 6). Thread por (canal, dono vigente) —
// ver model/MensagemPortal.js e a troca de dono em routes/channels.js
// (PUT :id admin arquiva a thread ao trocar ownerId). Lado do editor fica em
// routes/adminPortal.js (GET/POST /api/admin/mensagens/:canalId).
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Resolve o canalId a usar nas rotas de mensagem, dado o array de canais
 * ATIVOS do dono logado — MESMO critério de canalId do POST /portal/series
 * (1 canal = default, sempre ignorando o valor informado; >1 canal =
 * obrigatório). Diferença deliberada em relação a POST /portal/series: ali
 * um canalId alheio quando há >1 canal devolve 400 (é uma escolha inválida
 * num formulário de criação); aqui devolve 404 — ler/escrever mensagens de um
 * canal que não é seu é o mesmo caso de "não confirmar a existência de
 * recurso alheio" que serieDoDono/episodioDoDono já aplicam nesta rota.
 */
function resolverCanalIdDaMensagem(valorInformado, portalChannelIds) {
  if (portalChannelIds.length === 1) {
    return { channelId: portalChannelIds[0] };
  }
  if (!valorInformado) {
    return { error: 'canalId é obrigatório (você tem mais de um canal).', status: 400 };
  }
  if (!portalChannelIds.includes(String(valorInformado))) {
    return { error: 'Canal não encontrado.', status: 404 };
  }
  return { channelId: valorInformado };
}

// GET /api/portal/mensagens?canalId=&limit=&before= — mensagens da thread
// VIGENTE do dono no canal: { canalId, ownerUserId: req.user.id,
// arquivadaEm: null } — o histórico de um antecessor (troca de dono) fica
// arquivado e nunca aparece aqui. Ordem cronológica ASC.
//
// Paginação (simples, decidida nesta task): `limit` (padrão 100, teto 200) +
// `before` (ISO date, cursor) — sem `before`, devolve as `limit` mensagens
// mais RECENTES da thread (a cauda da conversa, como um chat); com `before`,
// devolve as `limit` mensagens mais recentes ANTES desse instante (rolar
// para cima = carregar mais antigas). Em ambos os casos a página volta em
// ordem ASC.
//
// DECISÃO (lidaEm simétrico — spec "Mensagem privada" + brief da Task 6):
// abrir a thread marca como lida TODA mensagem do EDITOR ainda não lida NA
// THREAD VIGENTE INTEIRA, independente de limit/before — não é uma feature
// de "marcar só o que a página mostrou", é "abrir a conversa". Mensagens do
// PRÓPRIO ilustrador nunca são tocadas aqui — a marca de leitura delas é
// espelhada em GET /api/admin/mensagens/:canalId (routes/adminPortal.js).
router.get('/mensagens', requireCanalDoUsuario, async (req, res) => {
  try {
    const resolvido = resolverCanalIdDaMensagem(req.query.canalId, req.portalChannelIds);
    if (resolvido.error) return res.status(resolvido.status).json({ error: resolvido.error });
    const channelId = resolvido.channelId;

    let limit = 100;
    if (req.query.limit !== undefined) {
      limit = parseInt(req.query.limit, 10);
      if (!Number.isInteger(limit) || limit < 1 || String(req.query.limit).trim() === '') {
        return res.status(400).json({ error: 'limit deve ser um número inteiro positivo.' });
      }
    }
    limit = Math.min(limit, 200);

    let before = null;
    if (req.query.before !== undefined) {
      before = new Date(req.query.before);
      if (isNaN(before.getTime())) {
        return res.status(400).json({ error: 'before deve ser uma data válida (ISO).' });
      }
    }

    const filtroThread = { canalId: channelId, ownerUserId: req.user.id, arquivadaEm: null };

    // Marca como lida ANTES de buscar — a resposta já reflete o lidaEm novo.
    await MensagemPortal.updateMany(
      { ...filtroThread, autorTipo: 'editor', lidaEm: null },
      { $set: { lidaEm: new Date() } }
    );

    const filtroBusca = { ...filtroThread };
    if (before) filtroBusca.createdAt = { $lt: before };

    const pagina = await MensagemPortal.find(filtroBusca).sort({ createdAt: -1 }).limit(limit).lean();
    pagina.reverse(); // devolve em ordem cronológica ASC

    res.json({ canalId: channelId, mensagens: pagina });
  } catch (err) {
    logger.error('[Portal] GET /mensagens', err);
    res.status(500).json({ error: 'Erro ao buscar mensagens.' });
  }
});

// POST /api/portal/mensagens — cria mensagem do ILUSTRADOR na thread vigente
// do seu canal. Allowlist ESTRITA: só texto (e canalId condicional, mesma
// regra do GET acima) entram no documento — refTipo/refId/autorTipo/
// autorUserId/ownerUserId do body são SEMPRE ignorados (nunca por spread).
// refTipo/refId neste bloco só nascem do lado do editor (devolução da Task 7
// preenche automaticamente via POST /admin/mensagens/:canalId).
router.post('/mensagens', requireCanalDoUsuario, async (req, res) => {
  try {
    const resolvido = resolverCanalIdDaMensagem(req.body.canalId, req.portalChannelIds);
    if (resolvido.error) return res.status(resolvido.status).json({ error: resolvido.error });

    const texto = req.body.texto;
    if (!texto || !String(texto).trim()) {
      return res.status(400).json({ error: 'texto é obrigatório.' });
    }

    const mensagem = await MensagemPortal.create({
      canalId: resolvido.channelId,
      ownerUserId: req.user.id,
      autorTipo: 'ilustrador',
      autorUserId: req.user.id,
      texto,
    });

    res.status(201).json(mensagem);
  } catch (err) {
    if (err.name === 'ValidationError') {
      return res.status(400).json({ error: err.message });
    }
    logger.error('[Portal] POST /mensagens', err);
    res.status(500).json({ error: 'Erro ao enviar mensagem.' });
  }
});

module.exports = router;
