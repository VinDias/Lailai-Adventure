/**
 * Coleções de obras e capítulos (projeto 806283 da 99). Regras em
 * services/colecaoService.js.
 *
 *   GET    /api/colecoes/minhas               (login)  as coleções de quem pede
 *   POST   /api/colecoes                      (login)  cria; multipart: title, description, capa (opcional; 20 envios de capa por hora por usuário)
 *   GET    /api/colecoes/:id                  (público) a tela da coleção
 *   PUT    /api/colecoes/:id                  (dono)   título, descrição e/ou capa nova
 *   DELETE /api/colecoes/:id                  (dono)
 *   DELETE /api/colecoes/:id/capa             (dono)
 *   POST   /api/colecoes/:id/itens            (dono)   { tipo: 'obra'|'capitulo', seriesId, episodeId? }
 *   PUT    /api/colecoes/:id/itens/ordem      (dono)   { ordem: [itemId, ...] }
 *   DELETE /api/colecoes/:id/itens/:itemId    (dono)
 */
const express = require('express');
const multer = require('multer');
const router = express.Router();
const verifyToken = require('../middlewares/verifyToken');
const optionalAuth = require('../middlewares/optionalAuth');
const logger = require('../utils/logger');
const colecoes = require('../services/colecaoService');
const { limiteDeCapa } = require('../middlewares/colecaoLimiters');

// Capa: memória (o buffer vai para o sharp), até 5 MB. O tipo que o navegador
// diz é só a primeira peneira; o serviço confere o conteúdo de verdade.
const TIPOS_DE_CAPA = ['image/jpeg', 'image/png', 'image/webp'];
const enviarCapa = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: colecoes.LIMITES.capaBytes, files: 1 },
  fileFilter: (req, file, cb) => {
    if (TIPOS_DE_CAPA.includes(file.mimetype)) return cb(null, true);
    cb(Object.assign(new Error('Envie uma imagem JPG, PNG ou WebP.'), { status: 400 }));
  },
}).single('capa');

function receberCapa(req, res, next) {
  enviarCapa(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: 'A capa pode ter no máximo 5 MB.' });
    if (err.status === 400) return res.status(400).json({ error: err.message });
    return res.status(400).json({ error: 'Não foi possível receber a imagem.' });
  });
}

/** Erro do serviço (com status) vira resposta com o motivo; o resto, 500 genérico. */
function responder(res, err, contexto) {
  if (err && err.status) return res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
  if (err && err.name === 'CastError') return res.status(404).json({ error: 'Coleção não encontrada.' });
  logger.error(`[Colecoes] ${contexto}`, err);
  return res.status(500).json({ error: 'Erro ao processar a coleção.' });
}

router.get('/minhas', verifyToken, async (req, res) => {
  try {
    res.json(await colecoes.listarMinhas(req.user));
  } catch (err) { responder(res, err, 'GET /minhas'); }
});

router.post('/', verifyToken, receberCapa, limiteDeCapa, async (req, res) => {
  try {
    res.status(201).json(await colecoes.criar(req.user, req.body || {}, req.file));
  } catch (err) { responder(res, err, 'POST /'); }
});

router.get('/:id', optionalAuth, async (req, res) => {
  try {
    res.json(await colecoes.verPublica(req.user, req.params.id));
  } catch (err) { responder(res, err, 'GET /:id'); }
});

router.put('/:id/itens/ordem', verifyToken, async (req, res) => {
  try {
    res.json(await colecoes.reordenar(req.user, req.params.id, (req.body || {}).ordem));
  } catch (err) { responder(res, err, 'PUT /:id/itens/ordem'); }
});

router.post('/:id/itens', verifyToken, async (req, res) => {
  try {
    res.status(201).json(await colecoes.adicionarItem(req.user, req.params.id, req.body || {}));
  } catch (err) { responder(res, err, 'POST /:id/itens'); }
});

router.delete('/:id/itens/:itemId', verifyToken, async (req, res) => {
  try {
    res.json(await colecoes.removerItem(req.user, req.params.id, req.params.itemId));
  } catch (err) { responder(res, err, 'DELETE /:id/itens/:itemId'); }
});

router.delete('/:id/capa', verifyToken, async (req, res) => {
  try {
    res.json(await colecoes.tirarCapa(req.user, req.params.id));
  } catch (err) { responder(res, err, 'DELETE /:id/capa'); }
});

router.put('/:id', verifyToken, receberCapa, limiteDeCapa, async (req, res) => {
  try {
    res.json(await colecoes.atualizar(req.user, req.params.id, req.body || {}, req.file));
  } catch (err) { responder(res, err, 'PUT /:id'); }
});

router.delete('/:id', verifyToken, async (req, res) => {
  try {
    await colecoes.excluir(req.user, req.params.id);
    res.json({ success: true });
  } catch (err) { responder(res, err, 'DELETE /:id'); }
});

module.exports = router;
