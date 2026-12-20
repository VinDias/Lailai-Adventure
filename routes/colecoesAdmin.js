/**
 * Moderação das coleções (projeto 806283): o administrador acha a coleção e
 * remove a capa imprópria ou a coleção inteira. Só isso: quem edita é o dono.
 * Cada ação fica no AdminLog (models/AdminLog.js).
 *
 *   GET    /api/admin/colecoes?q=&pagina=    lista (20 por página), mais novas primeiro
 *   DELETE /api/admin/colecoes/:id/capa
 *   DELETE /api/admin/colecoes/:id
 */
const express = require('express');
const router = express.Router();
const verifyToken = require('../middlewares/verifyToken');
const requireAdmin = require('../middlewares/requireAdmin');
const logger = require('../utils/logger');
const colecoes = require('../services/colecaoService');

function responder(res, err, contexto) {
  if (err && err.status) return res.status(err.status).json({ error: err.message });
  logger.error(`[ColecoesAdmin] ${contexto}`, err);
  return res.status(500).json({ error: 'Erro ao moderar a coleção.' });
}

router.get('/', verifyToken, requireAdmin, async (req, res) => {
  try {
    res.json(await colecoes.listarParaAdmin({ q: req.query.q, pagina: req.query.pagina }));
  } catch (err) { responder(res, err, 'GET /'); }
});

router.delete('/:id/capa', verifyToken, requireAdmin, async (req, res) => {
  try {
    res.json(await colecoes.removerCapaComoAdmin(req.user.id, req.params.id));
  } catch (err) { responder(res, err, 'DELETE /:id/capa'); }
});

router.delete('/:id', verifyToken, requireAdmin, async (req, res) => {
  try {
    await colecoes.excluirComoAdmin(req.user.id, req.params.id);
    res.json({ success: true });
  } catch (err) { responder(res, err, 'DELETE /:id'); }
});

module.exports = router;
