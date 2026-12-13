/**
 * Token Authentication do CDN do Bunny Stream: Base64URL(MD5(chave + caminho +
 * validade)), sem "=" no fim, assinado para o DIRETÓRIO do vídeo e declarado
 * na URL pelo parâmetro token_path. Um token só cobre tudo o que fica na pasta
 * do vídeo: a playlist, as playlists por resolução, os segmentos, o MP4 de
 * reserva e a capa.
 *
 * É a conta que a rota GET /api/bunny/signed-url sempre fez (consertos
 * 44692b6 e 43e7694; contrato fixado em tests/backend/signedUrlContrato.test.js,
 * que compara a URL inteira com uma string literal). Mora aqui desde a fase 8
 * para o vídeo do anúncio usar a MESMA conta, sem cópia.
 */
const crypto = require('crypto');

function tokenDoDiretorio(chave, videoId, expira) {
  const tokenPath = `/${videoId}/`;
  const token = crypto.createHash('md5').update(chave + tokenPath + expira).digest('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
  return { token, tokenPath };
}

/** URL de um arquivo da pasta do vídeo, assinada até `expira` (segundos). */
function urlAssinada({ hostname, chave, videoId, arquivo, expira }) {
  const { token, tokenPath } = tokenDoDiretorio(chave, videoId, expira);
  return `https://${hostname}${tokenPath}${arquivo}?token=${token}&expires=${expira}&token_path=${encodeURIComponent(tokenPath)}`;
}

module.exports = { tokenDoDiretorio, urlAssinada };
