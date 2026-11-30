// "Esta pessoa tem o bilhete desta obra?" — a pergunta que a porta de
// autorização (utils/autorizacaoConteudo.js) faz a cada leitura de conteúdo
// pago. Uma consulta com índice (userId, seriesId, status). A obra estar no
// catálogo é checado ANTES, em cada rota (publicação é o primeiro degrau da
// porta): obra fora do catálogo não chega aqui, e o bilhete volta a valer se
// ela voltar ao ar. Bilhete revogado (estorno) não vale.
const BilheteCinema = require('../models/BilheteCinema');

async function temBilheteAtivo(userId, seriesId) {
  if (!userId || !seriesId) return false;
  const achado = await BilheteCinema.exists({ userId, seriesId, status: 'ativo' });
  return !!achado;
}

module.exports = { temBilheteAtivo };
