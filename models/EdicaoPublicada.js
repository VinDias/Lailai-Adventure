/**
 * Edição de uma OBRA publicada, ou de um capítulo publicado de obra de VÍDEO
 * (V-Show, Anicom), feita pelo autor e à espera de aprovação (Fase 8, item 1:
 * "Edição pelo autor das obras de vídeo depois de postar: capa da obra, capa e
 * legenda por idioma do episódio, título e sinopse. Em obra publicada a
 * mudança passa pela Fila de Aprovação antes de ir ao ar").
 *
 * As mudanças ficam AQUI, à parte: a obra e o capítulo no ar (models/Series.js,
 * models/Episode.js) não mudam até o moderador aprovar. Combinado com o
 * cliente em 11/12/2026: a versão antiga continua no ar até a aprovação, para a
 * obra nunca ficar sem capa no meio do processo. Nenhuma rota pública precisa
 * saber que isto existe.
 *
 * Uma edição por alvo: o `_id` é o próprio `_id` da obra ou do capítulo. Duas
 * ações do autor ao mesmo tempo não criam duas (a segunda bate na chave e usa
 * a primeira). Aprovada ou descartada, o documento é apagado; a história fica
 * no AdminLog.
 *
 * Campo AUSENTE = sem mudança. Por idioma:
 *  - `capas.<l>`: URL nova = troca; '' = remover (volta a valer a capa original);
 *  - `legendas.<l>`: { url, bytes } = troca ou acrescenta; { remover: true } = remover.
 *
 * Capítulo de QUADRINHOS publicado continua com a edição dos painéis
 * (models/RevisaoEpisodio.js); esta edição é só da obra (qualquer tipo) e do
 * capítulo de vídeo.
 *
 * Ver services/edicaoPublicadaService.js.
 */
const mongoose = require('mongoose');

const LegendaNovaSchema = new mongoose.Schema({
  url: { type: String },
  bytes: { type: Number },
  remover: { type: Boolean },
}, { _id: false });

const EdicaoPublicadaSchema = new mongoose.Schema({
  _id: { type: mongoose.Schema.Types.ObjectId },
  alvo: { type: String, enum: ['obra', 'episodio'], required: true },
  seriesId: { type: mongoose.Schema.Types.ObjectId, ref: 'Series', required: true, index: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },

  // ─── as mudanças (ausente = sem mudança) ───
  title: { type: String },
  description: { type: String },
  // Sinopse traduzida (en/es/zh), calculada quando o autor salva a sinopse.
  // Ausente com `description` presente = tradução indisponível: na aprovação
  // as traduções antigas saem e o leitor de outro idioma vê a original.
  traducoes: {
    en: { type: String },
    es: { type: String },
    zh: { type: String },
  },
  // Capa principal: `cover_image` da obra ou `thumbnail` do capítulo.
  capa: { type: String },
  capas: {
    pt: { type: String },
    en: { type: String },
    es: { type: String },
    zh: { type: String },
  },
  legendas: {
    pt: { type: LegendaNovaSchema, default: undefined },
    en: { type: LegendaNovaSchema, default: undefined },
    es: { type: LegendaNovaSchema, default: undefined },
    zh: { type: LegendaNovaSchema, default: undefined },
  },

  // editando: o autor mexe. enviada: na fila, ninguém mexe. aprovando: trava
  // de segundos enquanto a troca acontece.
  status: { type: String, enum: ['editando', 'enviada', 'aprovando'], default: 'editando', index: true },
  submittedAt: { type: Date, default: null },
  // Quando a trava 'aprovando' foi posta. Trava velha (o processo caiu no
  // meio da aprovação) volta a valer como 'enviada' para o moderador
  // (services/edicaoPublicadaService.js, TRAVA_VENCE_MS): nada fica preso.
  aprovandoEm: { type: Date },
  // Última devolução do moderador: o motivo que o autor vê no Meu Estúdio.
  devolucao: {
    motivo: { type: String, default: null },
    em: { type: Date, default: null },
  },
}, { timestamps: true });

module.exports = mongoose.model('EdicaoPublicada', EdicaoPublicadaSchema);
