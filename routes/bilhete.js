/**
 * Bilhete de Cinema (Fase 7, frente C), só no site. Rotas finas por cima de
 * services/bilheteService.js: toda regra mora lá; aqui só HTTP.
 *
 *  POST /api/bilhete/create-session  { seriesId }  -> { url } do checkout do Stripe
 *  GET  /api/bilhete/me                            -> bilhetes ativos da pessoa, com aviso de saída
 *
 * O bilhete só existe depois do webhook (routes/payment.js, tipo
 * 'bilhete_cinema'). O usuário SEMPRE vem do token, nunca do corpo.
 */
const express = require('express');
const router = express.Router();
const verifyToken = require('../middlewares/verifyToken');
const logger = require('../utils/logger');
const servico = require('../services/bilheteService');

router.post('/create-session', verifyToken, async (req, res) => {
  try {
    const { seriesId } = req.body || {};
    res.json(await servico.criarSessaoDeCompra({ userId: req.user.id, role: req.user.role, seriesId }));
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    logger.error('[Bilhete] POST /create-session', err);
    res.status(500).json({ error: 'Erro ao criar a sessão de compra do bilhete.' });
  }
});

router.get('/me', verifyToken, async (req, res) => {
  try {
    res.json({ bilhetes: await servico.bilhetesDoUsuario(req.user.id) });
  } catch (err) {
    logger.error('[Bilhete] GET /me', err);
    res.status(500).json({ error: 'Erro ao buscar seus bilhetes.' });
  }
});

module.exports = router;
