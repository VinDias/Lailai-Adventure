/**
 * Portal do Ilustrador — lado do EDITOR (Fase 5 Bloco 1). Task 6: mensagens
 * por canal (thread vigente + arquivadas — o admin vê tudo). Task 7: Fila de
 * Aprovação — `GET /admin/aprovacoes` (pendentes com preview), `POST
 * /admin/aprovacoes/series/:id/aprovar` e `/episodes/:id/aprovar` (rotas
 * separadas por tipo — cada uma tem sua própria regra de publicação) e
 * `POST /admin/aprovacoes/:tipo/:id/devolver` (genérica — devolver não
 * publica nada, o efeito é o mesmo nos dois tipos). Montado em `/api/admin`
 * (server.js), NÃO em `/api/admin/mensagens`.
 */
const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const verifyToken = require('../middlewares/verifyToken');
const requireAdmin = require('../middlewares/requireAdmin');
const logger = require('../utils/logger');
const pick = require('../utils/pick');

const Channel = require('../models/Channel');
const Series = require('../models/Series');
const Episode = require('../models/Episode');
const MensagemPortal = require('../models/MensagemPortal');
const AdminLog = require('../models/AdminLog');
// Fase 5 Bloco 3: badge "Curadoria N" e removidaPelaCuradoria em GET /aprovacoes.
const CasoCuradoria = require('../models/CasoCuradoria');
// Fase 7, frente A, item 7: edição de episódio publicado, à espera de aprovação.
const RevisaoEpisodio = require('../models/RevisaoEpisodio');
const revisaoService = require('../services/revisaoEpisodioService');
// Fase 7, frente A, item 10: obras de V-Show e Anicom passam pela mesma fila.
const videoAutor = require('../services/videoAutorService');
// Fase 8, item 1: edição de obra no ar e de capítulo de vídeo no ar.
const edicaoPublicada = require('../services/edicaoPublicadaService');
const { responderCastError } = require('../utils/routeErrors');

const REF_TIPOS = ['series', 'episode'];

/**
 * Valida refTipo/refId do POST admin (item 4 da Task 6): os dois são
 * opcionais, mas só como PAR (um sem o outro é erro); refTipo precisa estar
 * no enum; refId precisa ser um ObjectId válido; e o recurso referenciado
 * precisa PERTENCER ao canal informado — senão o editor apontaria a mensagem
 * (e, na Task 7, a devolução) para a obra errada, mesmo sem querer.
 * Devolve { refTipo, refId } prontos para gravar, ou { error }.
 */
async function validarRef(refTipo, refId, canalId) {
  if (refTipo === undefined && refId === undefined) {
    return { refTipo: null, refId: null };
  }
  if (!refTipo || !refId) {
    return { error: 'refTipo e refId devem ser enviados juntos.' };
  }
  if (!REF_TIPOS.includes(refTipo)) {
    return { error: 'refTipo deve ser "series" ou "episode".' };
  }
  if (!mongoose.Types.ObjectId.isValid(refId)) {
    return { error: 'refId inválido.' };
  }

  if (refTipo === 'series') {
    const series = await Series.findById(refId).select('channelId').lean();
    if (!series || !series.channelId || String(series.channelId) !== String(canalId)) {
      return { error: 'refId não corresponde a uma série deste canal.' };
    }
  } else {
    const episode = await Episode.findById(refId).select('seriesId').lean();
    if (!episode) return { error: 'refId não corresponde a um episódio deste canal.' };
    const series = await Series.findById(episode.seriesId).select('channelId').lean();
    if (!series || !series.channelId || String(series.channelId) !== String(canalId)) {
      return { error: 'refId não corresponde a um episódio deste canal.' };
    }
  }

  return { refTipo, refId };
}

// GET /api/admin/mensagens/:canalId — TODAS as threads do canal (vigente +
// arquivadas — o admin vê tudo, diferente do dono comum que só vê a
// vigente). Shape: agrupado por thread { ownerUserId, arquivadaEm } — vigente
// primeiro (no máximo uma), depois as arquivadas da transferência mais
// recente para a mais antiga; mensagens de cada thread em ordem ASC.
//
// DECISÃO (lidaEm simétrico — espelha GET /api/portal/mensagens): abrir esta
// tela marca como lida TODA mensagem do ILUSTRADOR ainda não lida NO CANAL
// INTEIRO — vigente E arquivadas. Não faz sentido manter uma thread arquivada
// eternamente "não lida": o admin já está vendo o histórico completo aqui.
// Mensagens do PRÓPRIO editor nunca são tocadas.
router.get('/mensagens/:canalId', verifyToken, requireAdmin, async (req, res) => {
  try {
    const canal = await Channel.findById(req.params.canalId).lean();
    if (!canal) return res.status(404).json({ error: 'Canal não encontrado.' });

    await MensagemPortal.updateMany(
      { canalId: canal._id, autorTipo: 'ilustrador', lidaEm: null },
      { $set: { lidaEm: new Date() } }
    );

    const mensagens = await MensagemPortal.find({ canalId: canal._id }).sort({ createdAt: 1 }).lean();

    const threadsPorChave = new Map();
    for (const msg of mensagens) {
      const chave = `${msg.ownerUserId}:${msg.arquivadaEm ? new Date(msg.arquivadaEm).toISOString() : 'vigente'}`;
      if (!threadsPorChave.has(chave)) {
        threadsPorChave.set(chave, {
          ownerUserId: msg.ownerUserId,
          vigente: !msg.arquivadaEm,
          arquivadaEm: msg.arquivadaEm || null,
          mensagens: [],
        });
      }
      threadsPorChave.get(chave).mensagens.push(msg);
    }

    const threads = [...threadsPorChave.values()].sort((a, b) => {
      if (a.vigente !== b.vigente) return a.vigente ? -1 : 1;
      if (a.vigente) return 0; // só pode haver uma thread vigente por canal
      return new Date(b.arquivadaEm) - new Date(a.arquivadaEm);
    });

    res.json({ canalId: canal._id, threads });
  } catch (err) {
    if (responderCastError(err, res, 'Canal não encontrado.')) return;
    logger.error('[AdminPortal] GET /mensagens/:canalId', err);
    res.status(500).json({ error: 'Erro ao buscar mensagens do canal.' });
  }
});

// POST /api/admin/mensagens/:canalId — cria mensagem do EDITOR na thread do
// DONO ATUAL do canal. ownerUserId é SEMPRE resolvido aqui a partir do
// channel.ownerId — nunca vem do body (ownerId é required no schema de
// Channel; mesmo um canal sem ilustrador "de verdade" vinculado tem um
// ownerId válido — a mensagem cai na thread desse dono, o que é o
// comportamento correto). refTipo/refId opcionais e validados por validarRef.
router.post('/mensagens/:canalId', verifyToken, requireAdmin, async (req, res) => {
  try {
    const canal = await Channel.findById(req.params.canalId).lean();
    if (!canal) return res.status(404).json({ error: 'Canal não encontrado.' });

    const texto = req.body.texto;
    if (!texto || !String(texto).trim()) {
      return res.status(400).json({ error: 'texto é obrigatório.' });
    }

    const refResolvido = await validarRef(req.body.refTipo, req.body.refId, canal._id);
    if (refResolvido.error) {
      return res.status(400).json({ error: refResolvido.error });
    }

    const mensagem = await MensagemPortal.create({
      canalId: canal._id,
      ownerUserId: canal.ownerId,
      autorTipo: 'editor',
      autorUserId: req.user.id,
      texto,
      refTipo: refResolvido.refTipo,
      refId: refResolvido.refId,
    });

    res.status(201).json(mensagem);
  } catch (err) {
    if (err.name === 'ValidationError') {
      return res.status(400).json({ error: err.message });
    }
    if (responderCastError(err, res, 'Canal não encontrado.')) return;
    logger.error('[AdminPortal] POST /mensagens/:canalId', err);
    res.status(500).json({ error: 'Erro ao enviar mensagem.' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// Fila de Aprovação (Task 7). Pendentes = submetidos pelo portal do
// ilustrador (submittedAt preenchido) e ainda não publicados — draft do
// próprio admin (fluxo atual: cria draft, publica depois pelo PUT normal)
// NUNCA teve submittedAt preenchido, então fica fora por construção (mesmo
// marcador que routes/portal.js usa para decidir "Enviar para aprovação").
// ═══════════════════════════════════════════════════════════════════════════

// GET /api/admin/aprovacoes — fila de pendentes. Shape FLAT com `tipo:
// 'series'|'episode'` (decisão desta task, não pinada pela spec): um card
// por item, todos ordenados juntos por antiguidade — a UI da T10 não
// precisa intercalar dois arrays de novo. Cada item traz o preview que o
// Master precisa pra decidir sem abrir a obra (spec, "Aprovação").
//
// Fase 5 Bloco 2, Task 6: além dos `itens`, a resposta também traz
// `naoClassificadas` — contagem de séries JÁ PUBLICADAS sem content_rating
// (null OU campo ausente do acervo pré-B2; `{ content_rating: null }` no
// Mongo casa as duas situações, sem precisar de $exists). É a MESMA rota que
// o AdminDashboard já consulta uma vez no load para o badge da sidebar
// (Fase 5 Bloco 1, Task 10) — reaproveitada aqui em vez de criar uma rota
// nova só para esse número (spec: "decida a rota mais natural").
router.get('/aprovacoes', verifyToken, requireAdmin, async (req, res) => {
  try {
    const [seriesPendentes, episodiosPendentes, naoClassificadas] = await Promise.all([
      Series.find({ submittedAt: { $ne: null }, isPublished: false })
        .select('title description cover_image content_type content_rating_sugerida content_rating genre tags channelId submittedAt')
        .lean(),
      Episode.find({ submittedAt: { $ne: null }, status: { $ne: 'published' } })
        .select('title description thumbnail panels seriesId submittedAt bunnyVideoId video_url videoEnvio')
        .lean(),
      Series.countDocuments({ isPublished: true, content_rating: null }),
    ]);

    // Fase 5 Bloco 3 — as DUAS leituras da curadoria ficam FORA do Promise.all
    // acima e num try/catch próprio: esta rota é o único caminho do Master
    // para publicar (código do Bloco 1 em produção) e não pode cair junto com
    // um bloco novo. Degrada para badge zerado e nenhum aviso de remoção —
    // mesmo padrão da reavaliação isolada em routes/adminCuradoria.js
    // (GET /curadoria), onde um erro do gatilho de maturação não derruba a
    // listagem.
    let curadoria = { abertos: 0, graves: 0 };
    let removidos = [];
    try {
      // badge "Curadoria N" — mesma request do badge de Aprovações
      // (AdminDashboard.tsx refetchAprovacoesBadges), sem rota nova.
      const casosAbertos = await CasoCuradoria.find({ emAberto: true }).select('prioridade').lean();
      curadoria = { abertos: casosAbertos.length, graves: casosAbertos.filter(c => c.prioridade === 'grave').length };
      // Obra removida pela curadoria e reenviada pelo artista — o Master não
      // deve aprovar às cegas. Último caso 'remover' por série, uma query
      // $in + Map (sem N+1).
      removidos = seriesPendentes.length
        ? await CasoCuradoria.find({ seriesId: { $in: seriesPendentes.map(s => s._id) }, decisao: 'remover' })
            .sort({ decisaoEm: -1 }).select('seriesId decisaoEm motivoDecisao').lean()
        : [];
    } catch (err) {
      logger.error('[AdminPortal] curadoria indisponível na fila de aprovação', err && err.message);
      curadoria = { abertos: 0, graves: 0 };
      removidos = [];
    }
    const removidaPorSerie = new Map();
    for (const c of removidos) {
      const k = String(c.seriesId);
      if (!removidaPorSerie.has(k)) removidaPorSerie.set(k, { decisaoEm: c.decisaoEm, motivo: c.motivoDecisao ?? null });
    }

    // Séries dos episódios pendentes (o preview do episódio precisa de
    // título + isPublished da série-mãe — é o que a T10 usa pra saber se
    // deve orientar "aprove a série primeiro"). Uma query só, sem N+1.
    const seriesIdsDosEpisodios = [...new Set(episodiosPendentes.map(e => String(e.seriesId)))];
    const seriesDosEpisodios = seriesIdsDosEpisodios.length
      ? await Series.find({ _id: { $in: seriesIdsDosEpisodios } }).select('title isPublished channelId content_type').lean()
      : [];
    const seriePorId = new Map(seriesDosEpisodios.map(s => [String(s._id), s]));

    const canalIds = new Set();
    seriesPendentes.forEach(s => s.channelId && canalIds.add(String(s.channelId)));
    seriesDosEpisodios.forEach(s => s.channelId && canalIds.add(String(s.channelId)));
    const canais = canalIds.size
      ? await Channel.find({ _id: { $in: [...canalIds] } }).select('name').lean()
      : [];
    const canalPorId = new Map(canais.map(c => [String(c._id), c]));

    const previewCanal = (channelId) => {
      if (!channelId) return null;
      const canal = canalPorId.get(String(channelId));
      return { id: channelId, name: canal ? canal.name : null };
    };

    const itensSerie = seriesPendentes.map(s => ({
      tipo: 'series',
      id: s._id,
      title: s.title,
      description: s.description ?? null,
      cover_image: s.cover_image ?? null,
      // Item 10: o tipo da obra (hiqua, vcine = V-Show, hqcine = Anicom).
      content_type: s.content_type ?? 'hiqua',
      content_rating_sugerida: s.content_rating_sugerida ?? null,
      content_rating: s.content_rating ?? null,
      genre: s.genre ?? null,
      tags: s.tags ?? [],
      canal: previewCanal(s.channelId),
      submittedAt: s.submittedAt,
      removidaPelaCuradoria: removidaPorSerie.get(String(s._id)) ?? null,
    }));

    const itensEpisodio = episodiosPendentes.map(e => {
      const serie = seriePorId.get(String(e.seriesId));
      return {
        tipo: 'episode',
        id: e._id,
        title: e.title,
        description: e.description ?? null,
        thumbnail: e.thumbnail ?? null,
        panelCount: (e.panels || []).length,
        serie: serie ? { id: serie._id, title: serie.title, isPublished: !!serie.isPublished } : null,
        canal: previewCanal(serie && serie.channelId),
        submittedAt: e.submittedAt,
        // Item 10: episódio de obra de vídeo. O moderador assiste pelo player
        // do site (a URL assinada já é entregue ao admin para rascunho:
        // GET /api/bunny/signed-url).
        content_type: (serie && serie.content_type) ?? 'hiqua',
        ...(videoAutor.ehObraDeVideo(serie)
          ? { video: { videoId: e.bunnyVideoId ?? null, pronto: videoAutor.temVideoPronto(e), estado: videoAutor.resumo(e).estado } }
          : {}),
      };
    });

    // Frente A, item 7: edições de episódio PUBLICADO enviadas pelo autor
    // (`tipo: 'revisao'`, `id` = id do episódio). Leitura à parte e num
    // try/catch próprio, como a curadoria acima: a fila é o único caminho do
    // Master para publicar e não cai por causa de um bloco novo.
    let itensRevisao = [];
    try {
      itensRevisao = await itensDeRevisao();
    } catch (err) {
      logger.error('[AdminPortal] edições de publicados indisponíveis na fila de aprovação', err && err.message);
    }

    // Fase 8, item 1: edições de obra no ar e de capítulo de vídeo no ar
    // (`tipo: 'edicao'`, `id` = id da obra ou do capítulo, `alvo` diz qual),
    // com o antes e o depois de cada campo. Mesmo isolamento do bloco acima.
    let itensEdicao = [];
    try {
      itensEdicao = await edicaoPublicada.itensDaFila();
    } catch (err) {
      logger.error('[AdminPortal] edições de obra no ar indisponíveis na fila de aprovação', err && err.message);
    }

    const itens = [...itensSerie, ...itensEpisodio, ...itensRevisao, ...itensEdicao]
      .sort((a, b) => new Date(a.submittedAt) - new Date(b.submittedAt));

    res.json({ itens, naoClassificadas, curadoria });
  } catch (err) {
    logger.error('[AdminPortal] GET /aprovacoes', err);
    res.status(500).json({ error: 'Erro ao montar a fila de aprovação.' });
  }
});

/** Cards das edições de episódio publicado que estão na fila (item 7). */
async function itensDeRevisao() {
  const revisoes = await RevisaoEpisodio.find({ status: 'enviada' }).select('seriesId submittedAt panels._id').lean();
  if (revisoes.length === 0) return [];
  const [episodios, series] = await Promise.all([
    Episode.find({ _id: { $in: revisoes.map(r => r._id) } }).select('title description thumbnail status panels._id').lean(),
    Series.find({ _id: { $in: revisoes.map(r => r.seriesId) } }).select('title isPublished channelId').lean(),
  ]);
  const epPorId = new Map(episodios.map(e => [String(e._id), e]));
  const seriePorId = new Map(series.map(s => [String(s._id), s]));
  const canais = await Channel.find({ _id: { $in: series.map(s => s.channelId).filter(Boolean) } }).select('name').lean();
  const canalPorId = new Map(canais.map(c => [String(c._id), c]));
  return revisoes
    // Episódio apagado depois do envio: a edição não tem mais para onde ir.
    .filter(r => epPorId.has(String(r._id)))
    .map(r => {
      const ep = epPorId.get(String(r._id));
      const serie = seriePorId.get(String(r.seriesId));
      const canal = serie && serie.channelId ? canalPorId.get(String(serie.channelId)) : null;
      return {
        tipo: 'revisao',
        id: r._id,
        title: ep.title,
        description: ep.description ?? null,
        thumbnail: ep.thumbnail ?? null,
        panelCount: (r.panels || []).length,
        panelCountNoAr: (ep.panels || []).length,
        serie: serie ? { id: serie._id, title: serie.title, isPublished: !!serie.isPublished } : null,
        canal: serie && serie.channelId ? { id: serie.channelId, name: canal ? canal.name : null } : null,
        submittedAt: r.submittedAt,
      };
    });
}

/**
 * O que o leitor da fila precisa de um episódio (frente A, item 8): o mesmo
 * formato de GET /api/content/episodes/:id que o WebtoonReader já lê
 * (`panels` com `image_url`, `order` e `translationLayers`), mais a contagem
 * de painéis com balão por idioma, para o moderador ver de relance se um
 * idioma veio incompleto.
 */
const IDIOMAS_DO_LEITOR = ['pt', 'en', 'es', 'zh'];
function episodioParaLeitura(episode, serie, panels) {
  const porIdioma = Object.fromEntries(IDIOMAS_DO_LEITOR.map(l => [l, 0]));
  for (const p of panels || []) {
    const idiomas = new Set((p.translationLayers || []).map(c => c.language));
    for (const l of IDIOMAS_DO_LEITOR) if (idiomas.has(l)) porIdioma[l] += 1;
  }
  return {
    _id: episode._id,
    title: episode.title,
    episode_number: episode.episode_number,
    description: episode.description ?? null,
    thumbnail: episode.thumbnail ?? null,
    status: episode.status,
    submittedAt: episode.submittedAt ?? null,
    serie: serie ? { id: serie._id, title: serie.title } : null,
    panels: panels || [],
    porIdioma,
  };
}

// GET /api/admin/aprovacoes/episodes/:id/leitura — o episódio ENVIADO para
// aprovação, inteiro, para o moderador ler no mesmo leitor do público antes de
// aprovar (frente A, item 8). Só admin (requireAdmin: 401 sem login, 403 para
// qualquer outra conta, inclusive o próprio autor, que lê o rascunho dele pelo
// Meu Estúdio). Só item que está na fila: rascunho não enviado e episódio já
// publicado respondem 404 (o publicado se lê pela rota pública). Não conta
// visualização nem gera evento de leitura: não passa por /api/content.
router.get('/aprovacoes/episodes/:id/leitura', verifyToken, requireAdmin, async (req, res) => {
  try {
    const episode = await Episode.findById(req.params.id)
      .select('title episode_number description thumbnail status submittedAt panels seriesId')
      .lean();
    if (!episode || !episode.submittedAt || episode.status === 'published') {
      return res.status(404).json({ error: 'Este episódio não está aguardando aprovação.' });
    }
    const serie = await Series.findById(episode.seriesId).select('title').lean();
    res.json(episodioParaLeitura(episode, serie, episode.panels));
  } catch (err) {
    if (responderCastError(err, res, 'Episódio não encontrado.')) return;
    logger.error('[AdminPortal] GET /aprovacoes/episodes/:id/leitura', err);
    res.status(500).json({ error: 'Erro ao abrir o episódio para leitura.' });
  }
});

// GET /api/admin/aprovacoes/revisoes/:id/leitura — a EDIÇÃO de um episódio
// publicado que está na fila (frente A, item 7), no mesmo formato da leitura
// do item 8: o moderador lê no leitor como o episódio vai ficar. `:id` é o id
// do episódio. Só admin; só edição enviada (em rascunho do autor: 404).
router.get('/aprovacoes/revisoes/:id/leitura', verifyToken, requireAdmin, async (req, res) => {
  try {
    const rev = await RevisaoEpisodio.findOne({ _id: req.params.id, status: 'enviada' }).lean();
    const episode = rev ? await Episode.findById(rev._id).select('title episode_number description thumbnail status seriesId').lean() : null;
    if (!rev || !episode) return res.status(404).json({ error: 'Esta edição não está aguardando aprovação.' });
    const serie = await Series.findById(episode.seriesId).select('title').lean();
    res.json({
      ...episodioParaLeitura({ ...episode, submittedAt: rev.submittedAt, thumbnail: rev.thumbnail || episode.thumbnail }, serie, rev.panels),
      revisao: true,
    });
  } catch (err) {
    if (responderCastError(err, res, 'Edição não encontrada.')) return;
    logger.error('[AdminPortal] GET /aprovacoes/revisoes/:id/leitura', err);
    res.status(500).json({ error: 'Erro ao abrir a edição para leitura.' });
  }
});

// POST /api/admin/aprovacoes/revisoes/:id/aprovar — aprova a edição de um
// episódio publicado: os painéis da revisão passam a ser os do episódio, de
// uma vez, e os arquivos que saíram são apagados do Bunny. NÃO dispara aviso
// de capítulo novo nem recálculo (risco R7): é correção do que já está no ar.
router.post('/aprovacoes/revisoes/:id/aprovar', verifyToken, requireAdmin, async (req, res) => {
  try {
    const r = await revisaoService.aprovar(req.params.id);
    await AdminLog.create({
      adminId: req.user.id,
      action: 'APROVAR_REVISAO_EPISODIO',
      targetId: String(r.episode._id),
      details: { title: r.episode.title, seriesId: String(r.episode.seriesId), totalPaineis: r.totalPaineis, apagadosDoBunny: r.apagadosDoBunny },
    });
    res.json(r);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    if (responderCastError(err, res, 'Edição não encontrada.')) return;
    logger.error('[AdminPortal] POST /aprovacoes/revisoes/:id/aprovar', err);
    res.status(500).json({ error: 'Erro ao aprovar a edição.' });
  }
});

// POST /api/admin/aprovacoes/edicoes/:id/aprovar — aprova a edição de uma
// obra no ar ou de um capítulo de vídeo no ar (Fase 8, item 1): só os campos
// que o autor mudou vão ao ar, de uma vez; capas e legendas por idioma que
// saíram são apagadas do Bunny. Sem aviso de capítulo novo (R7).
router.post('/aprovacoes/edicoes/:id/aprovar', verifyToken, requireAdmin, async (req, res) => {
  try {
    const r = await edicaoPublicada.aprovar(req.params.id);
    await AdminLog.create({
      adminId: req.user.id,
      action: 'APROVAR_EDICAO_PUBLICADA',
      targetId: r.id,
      details: {
        alvo: r.alvo,
        title: r.doc && r.doc.title,
        seriesId: r.seriesId,
        campos: [
          ...['title', 'description', 'capa'].filter(k => r.mudancas[k] !== undefined),
          ...Object.keys(r.mudancas.capas).map(l => `capa-${l}`),
          ...Object.keys(r.mudancas.legendas).map(l => `legenda-${l}`),
        ],
        apagadosDoBunny: r.apagadosDoBunny,
      },
    });
    res.json(r);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    if (responderCastError(err, res, 'Edição não encontrada.')) return;
    logger.error('[AdminPortal] POST /aprovacoes/edicoes/:id/aprovar', err);
    res.status(500).json({ error: 'Erro ao aprovar a edição.' });
  }
});

// POST /api/admin/aprovacoes/series/:id/aprovar — publica uma série
// submetida. genre/tags/content_rating no body são OPCIONAIS na leitura do
// pick (o Master pode preenchê-los na mesma ação — a série do portal nasce
// sem gênero, T1/T4), mas content_rating final vira OBRIGATÓRIO logo abaixo.
// Reusa services/seriesPublishService.applySeriesUpdate — a MESMA função que
// PUT /api/content/series/:id chama — para o gênero final obrigatório, a
// tradução e o redisparo de push/recálculo seguirem exatamente a mesma
// regra dos dois caminhos, sem duplicar lógica que poderia divergir.
router.post('/aprovacoes/series/:id/aprovar', verifyToken, requireAdmin, async (req, res) => {
  try {
    const series = await Series.findById(req.params.id).select('submittedAt isPublished content_rating').lean();
    if (!series) return res.status(404).json({ error: 'Série não encontrada.' });
    if (!series.submittedAt) {
      return res.status(400).json({ error: 'Esta série não está aguardando aprovação (nada a aprovar).' });
    }
    if (series.isPublished) {
      return res.status(400).json({ error: 'Série já publicada.' });
    }

    const updates = pick(req.body, ['genre', 'tags', 'content_rating']);

    // Classificação etária final obrigatória para aprovar (Fase 5 Bloco 2,
    // Task 6 — spec, decisão "Classificação oficial"): body OU já salva na
    // série (sugerida do autor NUNCA é copiada automaticamente — o Master
    // decide ativamente, mesmo quando content_rating_sugerida existe). Esta
    // exigência mora AQUI, na rota — NUNCA em applySeriesUpdate, que
    // continua publicando sem rating pelo PUT admin do acervo (fail-safe do
    // filtro parental T4/T5 + o badge `naoClassificadas` acima cobrem o
    // resto do catálogo). Mensagem PINADA — não alterar o texto.
    const ratingFinal = 'content_rating' in updates ? updates.content_rating : series.content_rating;
    if (!ratingFinal) {
      return res.status(400).json({ error: 'Classificação etária é obrigatória para aprovar' });
    }

    updates.isPublished = true;
    updates.submittedAt = null;

    const { applySeriesUpdate } = require('../services/seriesPublishService');
    let publicada;
    try {
      publicada = await applySeriesUpdate(req.params.id, updates);
    } catch (err) {
      if (err.status) return res.status(err.status).json({ error: err.message });
      if (err.name === 'ValidationError') return res.status(400).json({ error: err.message });
      throw err;
    }

    await AdminLog.create({
      adminId: req.user.id,
      action: 'APROVAR_SERIE_PORTAL',
      targetId: String(publicada._id),
      details: { title: publicada.title, genre: publicada.genre, tags: publicada.tags, content_rating: publicada.content_rating },
    });

    res.json(publicada);
  } catch (err) {
    // Dívida T6 (1) — spec: catch mapeia CastError → 404 SÓ quando
    // `err.path === '_id'` (id malformado). CastError em QUALQUER OUTRO
    // campo (ex.: content_rating recebendo um array/objeto no body — o
    // Mongoose lança CastError ao castar pro String do schema, distinto da
    // ValidationError de enum já tratada dentro de applySeriesUpdate acima)
    // vira 400 legível — nunca 404, que mascararia um erro de INPUT do
    // próprio Master como se a série não existisse.
    if (responderCastError(err, res, 'Série não encontrada.')) return;
    logger.error('[AdminPortal] POST /aprovacoes/series/:id/aprovar', err);
    res.status(500).json({ error: 'Erro ao aprovar série.' });
  }
});

// POST /api/admin/aprovacoes/episodes/:id/aprovar — publica um episódio
// submetido. Regra da spec: só aprova se a SÉRIE já está publicada — se a
// série também está na fila, o Master aprova a série primeiro (a UI da T10
// ordena os cards nesse sentido; 400 orienta quem tentar fora de ordem).
// Dispara o MESMO par push+recálculo dos outros pontos de publicação de
// episódio (routes/content.js POST/PUT /episodes, services/
// episodePanelService.js, routes/bunnyWebhook.js×2) — mesmo padrão
// fire-and-forget, sem depender de nenhuma dessas rotas.
router.post('/aprovacoes/episodes/:id/aprovar', verifyToken, requireAdmin, async (req, res) => {
  try {
    const episode = await Episode.findById(req.params.id);
    if (!episode) return res.status(404).json({ error: 'Episódio não encontrado.' });
    if (!episode.submittedAt) {
      return res.status(400).json({ error: 'Este episódio não está aguardando aprovação (nada a aprovar).' });
    }
    if (episode.status === 'published') {
      return res.status(400).json({ error: 'Episódio já publicado.' });
    }

    const series = await Series.findById(episode.seriesId).select('isPublished content_type').lean();
    if (!series || !series.isPublished) {
      return res.status(400).json({ error: 'Aprove a série primeiro — este episódio pertence a uma série ainda não publicada.' });
    }

    // Frente A, item 10: episódio de obra de vídeo só vai ao ar com o vídeo
    // pronto (mesma regra do envio para aprovação, repetida aqui porque é
    // esta rota que publica). Desde 27/11/2026 não há mais espera pela
    // validade da autorização de envio; no lugar, o Bunny é consultado agora:
    // vídeo que deixou de estar pronto (trocado depois de enviado) tira o
    // episódio da fila e a aprovação não acontece.
    if (videoAutor.ehObraDeVideo(series)) {
      if (!videoAutor.temVideoPronto(episode)) {
        return res.status(400).json({ error: 'O vídeo deste episódio não está pronto. Não é possível aprovar.' });
      }
      const conferido = await videoAutor.conferirAntesDeAprovar(episode);
      if (!conferido.ok) return res.status(409).json({ error: conferido.mensagem, saiuDaFila: true });
    }

    episode.status = 'published';
    episode.submittedAt = null;
    await episode.save();

    require('../services/notificationService')
      .notifyEpisodePublished(episode._id)
      .catch(err => logger.error('[Push] Falha no envio de capitulo novo', err));
    require('../services/recommendationService').dispararRecalculo(episode.seriesId, 'capitulo_publicado');

    await AdminLog.create({
      adminId: req.user.id,
      action: 'APROVAR_EPISODIO_PORTAL',
      targetId: String(episode._id),
      details: { title: episode.title, seriesId: String(episode.seriesId) },
    });

    res.json(episode);
  } catch (err) {
    if (responderCastError(err, res, 'Episódio não encontrado.')) return;
    logger.error('[AdminPortal] POST /aprovacoes/episodes/:id/aprovar', err);
    res.status(500).json({ error: 'Erro ao aprovar episódio.' });
  }
});

// POST /api/admin/aprovacoes/:tipo/:id/devolver — devolve uma série ou
// episódio submetido: limpa submittedAt (volta a rascunho editável/reenviável
// pelo portal — routes/portal.js já trata submittedAt:null dessa forma) e
// cria a MensagemPortal do editor com refTipo/refId apontando o recurso,
// reusando o MESMO shape de POST /api/admin/mensagens/:canalId (Task 6).
// NÃO toca isPublished/status — só a aprovação publica. Devolver uma série
// NÃO devolve os episódios dela em cascata (spec, INFO da T4): cada
// capítulo é aprovado/devolvido um a um pelo Master.
router.post('/aprovacoes/:tipo/:id/devolver', verifyToken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    // Normaliza a assimetria com as rotas de aprovar, que usam o plural na
    // URL (.../aprovacoes/episodes/:id/aprovar): 'episodes' também é aceito
    // aqui, mapeado para o singular ANTES do check contra REF_TIPOS e de
    // qualquer gravação — refTipo salvo continua sempre 'episode'.
    const tipo = req.params.tipo === 'episodes' ? 'episode' : req.params.tipo;

    // Frente A, item 7: devolver a EDIÇÃO de um episódio publicado. A edição
    // volta para o autor com o motivo (que ele vê no Meu Estúdio e na
    // conversa do canal); o episódio no ar não é tocado.
    if (tipo === 'revisao' || tipo === 'revisoes') {
      const r = await revisaoService.devolver(id, req.body.texto, req.user.id);
      await AdminLog.create({
        adminId: req.user.id,
        action: 'DEVOLVER_REVISAO_EPISODIO',
        targetId: String(id),
        details: { texto: String(req.body.texto).trim(), canalId: r.canalId },
      });
      return res.json({ success: true, mensagem: r.mensagem, revisao: r.revisao });
    }

    // Fase 8, item 1: devolver a edição de obra no ar ou de capítulo de vídeo
    // no ar. Volta para o autor com o motivo; nada muda no ar.
    if (tipo === 'edicao' || tipo === 'edicoes') {
      const r = await edicaoPublicada.devolver(id, req.body.texto, req.user.id);
      await AdminLog.create({
        adminId: req.user.id,
        action: 'DEVOLVER_EDICAO_PUBLICADA',
        targetId: String(id),
        details: { alvo: r.edicao.alvo, texto: String(req.body.texto).trim(), canalId: r.canalId },
      });
      return res.json({ success: true, mensagem: r.mensagem, edicao: r.edicao });
    }

    if (!REF_TIPOS.includes(tipo)) {
      return res.status(404).json({ error: 'Tipo inválido — use "series" ou "episode".' });
    }

    const texto = req.body.texto;
    if (!texto || !String(texto).trim()) {
      return res.status(400).json({ error: 'texto é obrigatório.' });
    }

    let resource, canalId;
    if (tipo === 'series') {
      resource = await Series.findById(id);
      if (!resource) return res.status(404).json({ error: 'Série não encontrada.' });
      canalId = resource.channelId;
    } else {
      resource = await Episode.findById(id);
      if (!resource) return res.status(404).json({ error: 'Episódio não encontrado.' });
      const serieDoEpisodio = await Series.findById(resource.seriesId).select('channelId').lean();
      canalId = serieDoEpisodio && serieDoEpisodio.channelId;
    }

    if (!resource.submittedAt) {
      return res.status(400).json({ error: 'Este item não está aguardando aprovação (nada a devolver).' });
    }
    if (!canalId) {
      return res.status(404).json({ error: 'Canal do recurso não encontrado.' });
    }

    const canal = await Channel.findById(canalId).lean();
    if (!canal) return res.status(404).json({ error: 'Canal não encontrado.' });

    resource.submittedAt = null;
    await resource.save();

    const mensagem = await MensagemPortal.create({
      canalId: canal._id,
      ownerUserId: canal.ownerId,
      autorTipo: 'editor',
      autorUserId: req.user.id,
      texto,
      refTipo: tipo,
      refId: resource._id,
    });

    await AdminLog.create({
      adminId: req.user.id,
      action: tipo === 'series' ? 'DEVOLVER_SERIE_PORTAL' : 'DEVOLVER_EPISODIO_PORTAL',
      targetId: String(resource._id),
      details: { texto, canalId: String(canal._id) },
    });

    res.json({ success: true, mensagem });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    if (responderCastError(err, res, 'Recurso não encontrado.')) return;
    logger.error('[AdminPortal] POST /aprovacoes/:tipo/:id/devolver', err);
    res.status(500).json({ error: 'Erro ao devolver.' });
  }
});

module.exports = router;
