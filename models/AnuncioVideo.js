const mongoose = require('mongoose');

/**
 * Vídeo enviado no cadastro de anúncio (fase 8, item 2). O arquivo vai do
 * navegador direto ao Bunny Stream (TUS, como o vídeo do episódio do autor);
 * aqui fica o que o servidor sabe dele, do pedido de envio até a conversão.
 *
 * Fica fora do anúncio porque o vídeo nasce ANTES de o anúncio ser salvo
 * (o admin escolhe o vídeo no formulário de um anúncio novo). O anúncio
 * guarda o mesmo `videoId` em `Ad.video_id`. Vídeo que ninguém salvou é
 * apagado (services/anuncioVideoService.js, limparOrfaos).
 *
 * Estados: enviando (autorização dada, arquivo subindo) → processando (o
 * Bunny recebeu e converte) → pronto (convertido e dentro dos limites), ou
 * recusado (convertido, mas fora dos limites de duração ou proporção) ou
 * erro (a conversão falhou). Recusado e erro saem do Bunny na hora
 * (`foraDoBunny`); o registro fica para a tela mostrar o motivo.
 *
 * Apagar é sempre Bunny primeiro, registro depois: se o Bunny não responde,
 * o registro fica com `tentouApagarEm` e a varredura periódica tenta de novo
 * (antes o registro sumia e o vídeo ficava no Bunny sem ninguém saber).
 */
const AnuncioVideoSchema = new mongoose.Schema({
  videoId: { type: String, required: true, unique: true },
  estado: { type: String, enum: ['enviando', 'processando', 'pronto', 'recusado', 'erro'], default: 'enviando' },
  motivo: { type: String, default: null },
  nomeArquivo: { type: String },
  tamanho: { type: Number },
  tipo: { type: String },
  // Lido pela tela no arquivo, antes do envio (pode faltar).
  informado: {
    duracao: { type: Number },
    largura: { type: Number },
    altura: { type: Number },
  },
  // Lido pelo Bunny depois da conversão.
  medido: {
    duracao: { type: Number },
    largura: { type: Number },
    altura: { type: Number },
    rotacao: { type: Number },
  },
  // O que o anúncio toca, dentro da pasta do vídeo no CDN: play_720p.mp4 ou playlist.m3u8.
  arquivo: { type: String, default: null },
  // Capa gerada pelo Bunny (thumbnail), usada quando o anúncio não tem imagem.
  capa: { type: String, default: null },
  autorizadoAte: { type: Date },
  consultadoEm: { type: Date },
  // O vídeo já saiu do Bunny (recusado ou com erro: o registro fica pelo motivo).
  foraDoBunny: { type: Boolean, default: false },
  // Última tentativa de apagar no Bunny que falhou (a varredura tenta de novo).
  tentouApagarEm: { type: Date },
  criadoPor: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });

module.exports = mongoose.model('AnuncioVideo', AnuncioVideoSchema);
