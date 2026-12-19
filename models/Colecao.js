const mongoose = require('mongoose');

/**
 * Coleção de obras e capítulos (projeto 806283 da 99), estilo playlist.
 *
 * Qualquer usuário cadastrado cria coleções. Cada item é uma REFERÊNCIA (a obra
 * inteira ou um capítulo), nunca uma cópia: a coleção não guarda mídia, painel
 * nem vídeo, e por isso nunca libera conteúdo pago. Quem abre um item cai no
 * fluxo normal da obra, com as mesmas regras de sempre (Premium, Bilhete,
 * classificação etária, controle dos pais).
 *
 * A ordem dos itens é a ordem do array. Obra ou capítulo apagado, despublicado
 * ou escondido pela classificação continua referenciado aqui; quem monta a
 * resposta (services/colecaoService.js) o omite para o público e o mostra como
 * "indisponível" só para o dono, que pode removê-lo.
 */
const ItemSchema = new mongoose.Schema({
  tipo: { type: String, enum: ['obra', 'capitulo'], required: true },
  seriesId: { type: mongoose.Schema.Types.ObjectId, ref: 'Series', required: true },
  // Só no item de capítulo.
  episodeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Episode' },
  addedAt: { type: Date, default: Date.now },
});

const ColecaoSchema = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  title: { type: String, required: true, trim: true, maxlength: 80 },
  description: { type: String, default: '', trim: true, maxlength: 500 },
  // URL do nosso CDN (JPEG 1200x630, o formato do cartão das redes). Vazio =
  // sem capa (o admin pode remover uma capa imprópria).
  cover_image: { type: String, default: '' },
  items: { type: [ItemSchema], default: [] },
}, { timestamps: true });

module.exports = mongoose.model('Colecao', ColecaoSchema);
