/**
 * Lorwriter dentro do Meu Estúdio: armazenamento no servidor da Lorflux (Fase 8,
 * frente 3). Regras e garantias em services/lorwriterService.js.
 *
 *  GET    /api/lorwriter/cota
 *  GET    /api/lorwriter/projetos                      (sem o texto: resumo para o painel)
 *  POST   /api/lorwriter/projetos
 *  GET    /api/lorwriter/projetos/:id
 *  PUT    /api/lorwriter/projetos/:id                  (exige doc_version)
 *  DELETE /api/lorwriter/projetos/:id                  { confirm: true }
 *  GET|POST /api/lorwriter/projetos/:id/{revisoes,comentarios,personagens,locais,outline}
 *  PUT|DELETE /api/lorwriter/projetos/:id/{comentarios,personagens,locais,outline}/:itemId
 *  DELETE /api/lorwriter/projetos/:id/revisoes/:itemId
 *  POST   /api/lorwriter/projetos/:id/revisoes/podar   { ids }
 *  PUT    /api/lorwriter/projetos/:id/outline/ordem    { items: [{ id, order }] }
 *  GET|POST /api/lorwriter/mix, PUT|DELETE /api/lorwriter/mix/:id  (PUT exige doc_version)
 *  As listas de registros do projeto aceitam ?limit=N.
 *
 * Só autor (dono de canal ativo). A conta vem do token, nunca do corpo.
 */
const express = require('express');
const router = express.Router();
const verifyToken = require('../middlewares/verifyToken');
const Channel = require('../models/Channel');
const logger = require('../utils/logger');
const servico = require('../services/lorwriterService');

router.use(verifyToken);

router.use(async (req, res, next) => {
  try {
    const canal = await Channel.exists({ ownerId: req.user.id, isActive: true });
    if (!canal) return res.status(403).json({ error: 'O Lorwriter é do Meu Estúdio: só para quem é dono de um canal ativo.', code: 'NOT_AUTHOR' });
    next();
  } catch (err) {
    logger.error('[Lorwriter] guarda de autor', err);
    res.status(500).json({ error: 'Erro ao verificar seus canais.' });
  }
});

function responder(res, err, contexto) {
  if (err.status) {
    const corpo = { error: err.message };
    for (const k of ['code', 'doc_version', 'used', 'limit', 'log']) if (err[k] !== undefined) corpo[k] = err[k];
    return res.status(err.status).json(corpo);
  }
  logger.error(`[Lorwriter] ${contexto}`, err);
  return res.status(500).json({ error: 'Erro interno no Lorwriter.' });
}

const rota = (contexto, fn, status = 200) => async (req, res) => {
  try {
    res.status(status).json(await fn(req));
  } catch (err) {
    responder(res, err, contexto);
  }
};
const eu = (req) => req.user.id;

router.get('/cota', rota('GET /cota', req => servico.cota(eu(req))));
router.get('/projetos', rota('GET /projetos', req => servico.listarProjetos(eu(req))));
router.post('/projetos', rota('POST /projetos', req => servico.criarProjeto(eu(req), req.body), 201));
router.get('/projetos/:id', rota('GET /projetos/:id', req => servico.obterProjeto(eu(req), req.params.id)));
router.put('/projetos/:id', rota('PUT /projetos/:id', req => servico.gravarProjeto(eu(req), req.params.id, req.body)));
router.delete('/projetos/:id', rota('DELETE /projetos/:id', req => servico.excluirProjeto(eu(req), req.params.id, req.body || {})));

// Rotas fixas antes das de `:itemId`.
router.post('/projetos/:id/revisoes/podar', rota('POST revisoes/podar', req => servico.podarRevisoes(eu(req), req.params.id, req.body?.ids)));
router.put('/projetos/:id/outline/ordem', rota('PUT outline/ordem', req => servico.reordenarOutline(eu(req), req.params.id, req.body?.items)));

for (const nome of ['revisoes', 'comentarios', 'personagens', 'locais', 'outline']) {
  router.get(`/projetos/:id/${nome}`, rota(`GET ${nome}`, req => servico.listarFilhos(eu(req), req.params.id, nome, { limit: req.query.limit })));
  router.post(`/projetos/:id/${nome}`, rota(`POST ${nome}`, req => servico.criarFilho(eu(req), req.params.id, nome, req.body), 201));
  router.put(`/projetos/:id/${nome}/:itemId`, rota(`PUT ${nome}`, req => servico.alterarFilho(eu(req), req.params.id, nome, req.params.itemId, req.body)));
  router.delete(`/projetos/:id/${nome}/:itemId`, rota(`DELETE ${nome}`, req => servico.removerFilho(eu(req), req.params.id, nome, req.params.itemId)));
}

router.get('/mix', rota('GET /mix', req => servico.listarMix(eu(req))));
router.post('/mix', rota('POST /mix', req => servico.criarMix(eu(req), req.body), 201));
router.put('/mix/:id', rota('PUT /mix/:id', req => servico.alterarMix(eu(req), req.params.id, req.body)));
router.delete('/mix/:id', rota('DELETE /mix/:id', req => servico.removerMix(eu(req), req.params.id)));

module.exports = router;
