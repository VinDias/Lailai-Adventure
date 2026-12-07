/**
 * Legendas e capas por idioma (Fase 7, frente B, itens 1 e 2).
 * Regras em services/midiaPorIdiomaService.js. Serve o Gerenciar Conteúdo
 * (admin) e o Meu Estúdio (dono do canal, só em rascunho não enviado).
 *
 *  PUT    /api/midia-idioma/episodios/:id/legendas/:idioma   multipart, campo "arquivo" (.srt ou .vtt)
 *  DELETE /api/midia-idioma/episodios/:id/legendas/:idioma
 *  GET    /api/midia-idioma/episodios/:id/legendas/:idioma   WebVTT para o player (mesma porta de acesso do vídeo)
 *  PUT    /api/midia-idioma/episodios/:id/capa/:idioma       multipart, campo "arquivo" (JPEG/PNG)
 *  DELETE /api/midia-idioma/episodios/:id/capa/:idioma
 *  PUT    /api/midia-idioma/obras/:id/capa/:idioma           multipart, campo "arquivo" (JPEG/PNG)
 *  DELETE /api/midia-idioma/obras/:id/capa/:idioma
 *
 * O GET da legenda existe porque o <track> do navegador não manda o token de
 * login e o CDN do Bunny pode não mandar CORS: o player busca o texto aqui
 * (com o token) e entrega ao <track> como Blob.
 */
const express = require('express');
const multer = require('multer');
const router = express.Router();
const verifyToken = require('../middlewares/verifyToken');
const optionalAuth = require('../middlewares/optionalAuth');
const logger = require('../utils/logger');
const Episode = require('../models/Episode');
const bunnyStorage = require('../utils/bunnyStorage');
const { podeVerRascunho } = require('../utils/ownership');
const { autorizarConteudo, responderBloqueio } = require('../utils/autorizacaoConteudo');
const servico = require('../services/midiaPorIdiomaService');

const LEGENDA_TIMEOUT_MS = 5000;

function responderErro(res, err, contexto) {
  if (err.status) return res.status(err.status).json({ error: err.message });
  logger.error(`[MidiaPorIdioma] ${contexto}`, err);
  return res.status(500).json({ error: 'Erro interno ao tratar legenda ou capa.' });
}

const umArquivo = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: servico.CAPA_MAX_BYTES, files: 1, fields: 3 },
}).single('arquivo');

function comArquivo(req, res, next) {
  umArquivo(req, res, (err) => {
    if (!err) return next();
    const grande = err.code === 'LIMIT_FILE_SIZE';
    res.status(grande ? 413 : 400).json({ error: grande ? 'Arquivo grande demais (máximo de 5 MB).' : err.message });
  });
}

// Leitura da legenda: a MESMA decisão do detalhe do episódio
// (routes/content.js GET /episodes/:id), antes de qualquer arquivo sair.
router.get('/episodios/:id/legendas/:idioma', optionalAuth, async (req, res) => {
  try {
    if (!servico.IDIOMAS.includes(req.params.idioma)) return res.status(404).json({ error: 'Legenda não encontrada.' });
    let episode;
    try {
      episode = await Episode.findById(req.params.id)
        .populate('seriesId', 'title cover_image content_type isPublished channelId content_rating tags isPremium isFechada bilhetePrecoCents')
        .lean();
    } catch (e) {
      if (e.name === 'CastError') return res.status(404).json({ error: 'Legenda não encontrada.' });
      throw e;
    }
    if (!episode) return res.status(404).json({ error: 'Legenda não encontrada.' });
    const serie = episode.seriesId;
    const publicado = episode.status === 'published' && !!serie && serie.isPublished === true;
    if (!publicado) {
      if (!(serie && await podeVerRascunho(req.user, serie.channelId))) return res.status(404).json({ error: 'Legenda não encontrada.' });
    } else {
      const a = await autorizarConteudo(req.user, { serie, episodio: episode });
      if (!a.ok) {
        if (a.motivo === 'classificacao') return res.status(404).json({ error: 'Legenda não encontrada.' });
        return responderBloqueio(res, a.motivo, serie);
      }
    }
    const legenda = (episode.subtitles || []).find(s => s.language === req.params.idioma);
    if (!legenda || !bunnyStorage.caminhoDaUrl(legenda.url)) return res.status(404).json({ error: 'Legenda não encontrada.' });

    // Tempo limite (cabeçalho E corpo): o servidor é um processo único e um CDN
    // que não responde não pode prender o leitor para sempre.
    const limiteMs = Number(process.env.LEGENDA_FETCH_TIMEOUT_MS) || LEGENDA_TIMEOUT_MS;
    const controle = new AbortController();
    const relogio = setTimeout(() => controle.abort(), limiteMs);
    let texto;
    try {
      const r = await fetch(legenda.url, { signal: controle.signal });
      if (!r.ok) {
        logger.error(`[MidiaPorIdioma] CDN respondeu ${r.status} para a legenda ${req.params.id}/${req.params.idioma}`);
        return res.status(502).json({ error: 'Não foi possível carregar a legenda agora.' });
      }
      texto = await r.text();
    } catch (e) {
      logger.error(`[MidiaPorIdioma] CDN ${controle.signal.aborted ? `sem resposta em ${limiteMs} ms` : 'inacessível'} para a legenda ${req.params.id}/${req.params.idioma}`, e && e.message);
      return res.status(502).json({ error: 'Não foi possível carregar a legenda agora.' });
    } finally {
      clearTimeout(relogio);
    }
    res.set('Content-Type', 'text/vtt; charset=utf-8');
    res.set('Cache-Control', 'private, max-age=300');
    res.send(texto);
  } catch (err) {
    responderErro(res, err, 'GET legenda');
  }
});

router.use(verifyToken);

const rotas = [
  ['put', '/episodios/:id/legendas/:idioma', 'salvarLegenda', 'episodeId', true],
  ['delete', '/episodios/:id/legendas/:idioma', 'removerLegenda', 'episodeId', false],
  ['put', '/episodios/:id/capa/:idioma', 'salvarCapaDoEpisodio', 'episodeId', true],
  ['delete', '/episodios/:id/capa/:idioma', 'removerCapaDoEpisodio', 'episodeId', false],
  ['put', '/obras/:id/capa/:idioma', 'salvarCapaDaObra', 'seriesId', true],
  ['delete', '/obras/:id/capa/:idioma', 'removerCapaDaObra', 'seriesId', false],
];
for (const [metodo, caminho, funcao, chaveId, temArquivo] of rotas) {
  router[metodo](caminho, ...(temArquivo ? [comArquivo] : []), async (req, res) => {
    try {
      const args = { user: req.user, [chaveId]: req.params.id, idioma: req.params.idioma };
      if (temArquivo) args.buffer = req.file?.buffer;
      res.json(await servico[funcao](args));
    } catch (err) {
      responderErro(res, err, `${metodo.toUpperCase()} ${caminho}`);
    }
  });
}

module.exports = router;
