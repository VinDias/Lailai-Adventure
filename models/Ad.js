const mongoose = require('mongoose');

const AdSchema = new mongoose.Schema({
  title: { type: String, required: true },
  // Obrigatória quando o anúncio não tem vídeo (routes/ads.js confere). O
  // banner do feed só mostra anúncio com imagem; ele nunca toca vídeo.
  image_url: { type: String },
  // ANTIGO (antes da fase 8): endereço MP4/WebM digitado no cadastro. Continua
  // tocando nos anúncios que já têm; o cadastro novo envia o arquivo.
  video_url: { type: String },
  // Fase 8, item 2: vídeo enviado no cadastro, guardado no Bunny Stream. O
  // estado e o que tocar estão em models/AnuncioVideo.js, com o mesmo videoId.
  // Toca só no anúncio de tela cheia (pulável); a imagem vira a capa.
  video_id: { type: String, default: null },
  link_url: { type: String },
  advertiser: { type: String },
  // Fase 7 B3: 'terceiro' = anúncio de quem paga a Lorflux; 'promocao' = divulgação
  // das produções da própria Lorflux (não gera receita, não entra no pool de
  // royalties). Anúncios antigos, sem o campo, valem como 'terceiro'.
  tipo: { type: String, enum: ['terceiro', 'promocao'], default: 'terceiro' },
  // Onde o anúncio aparece: 'banner' (feeds, só imagem) ou 'tela_cheia' (o
  // pulável). Sem formato (null) = anúncio antigo ainda não classificado
  // (services/anuncioFormatoService.js): segue nos dois lugares, como antes.
  formato: { type: String, enum: ['banner', 'tela_cheia', null], default: null },
  isActive: { type: Boolean, default: true },
  impressions: { type: Number, default: 0 },
  clicks: { type: Number, default: 0 },
  startsAt: { type: Date },
  endsAt: { type: Date }
}, { timestamps: true });

module.exports = mongoose.model('Ad', AdSchema);
