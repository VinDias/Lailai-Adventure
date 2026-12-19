/**
 * Limites de taxa das coleções (projeto 806283).
 *
 *  - limiteDeCapa: envio de capa por USUÁRIO, 20 por hora (POST / e PUT /:id com
 *    arquivo). Cada envio faz o sharp redimensionar até 5 MB e grava no Bunny;
 *    sem teto, uma conta só gastaria CPU e armazenamento sem parar. Só conta
 *    pedido que traz arquivo (`req.file`, depois do multer): o app manda multipart
 *    mesmo sem capa, e editar título ou criar sem capa não gastam a cota.
 *  - limiteDoCard: GET /colecao/:id (fora de /api, portanto fora do limite
 *    global), por IP, 240 por minuto. Passou disso, a rota NÃO responde 429: ela
 *    devolve o index.html puro (200) sem consultar o banco. Assim o robô das redes
 *    nunca é barrado (no pior caso o card não é gerado naquele minuto) e o banco
 *    fica protegido de uma enxurrada.
 *
 * Em teste ficam desligados, como os outros limites do projeto
 * (middlewares/accountLimiter.js), salvo COLECOES_LIMITES=1, que os liga com o
 * teto de COLECOES_LIMITE_TESTE (para os testes dos próprios limites).
 */
const rateLimit = require('express-rate-limit');

const ligado = () => process.env.NODE_ENV !== 'test' || process.env.COLECOES_LIMITES === '1';
const teto = (normal) => () => (process.env.NODE_ENV === 'test' && process.env.COLECOES_LIMITE_TESTE
  ? Number(process.env.COLECOES_LIMITE_TESTE)
  : normal);

function comLigaDesliga(limitador) {
  const f = (req, res, next) => (ligado() ? limitador(req, res, next) : next());
  f.resetKey = (k) => limitador.resetKey(k);
  return f;
}

const limiteDeCapa = comLigaDesliga(rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: teto(20),
  standardHeaders: true,
  legacyHeaders: false,
  // Depois de verifyToken: req.user sempre existe, a chave nunca cai em IP.
  keyGenerator: (req) => String(req.user.id),
  // Depois do multer (receberCapa): conta só pedido que TRAZ arquivo. Não basta olhar
  // o Content-Type: o app sempre manda multipart (FormData), mesmo sem capa.
  skip: (req) => !req.file,
  message: { error: 'Muitos envios de capa em pouco tempo. Tente de novo mais tarde.', code: 'muitos_envios_de_capa' },
}));

/** `aoPassar(req, res, next)` atende o pedido que passou do teto (ver acima). */
function criarLimiteDoCard(aoPassar) {
  return comLigaDesliga(rateLimit({
    windowMs: 60 * 1000,
    limit: teto(240),
    standardHeaders: false,
    legacyHeaders: false,
    handler: aoPassar,
  }));
}

module.exports = { limiteDeCapa, criarLimiteDoCard };
