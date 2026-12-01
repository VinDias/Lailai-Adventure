const mongoose = require('mongoose');

const AdSchema = new mongoose.Schema({
  title: { type: String, required: true },
  image_url: { type: String, required: true },
  // MP4/WebM opcional: quando presente, o interstitial toca o vídeo e a
  // image_url vira poster/fallback (inclusive no banner de feed).
  video_url: { type: String },
  link_url: { type: String },
  advertiser: { type: String },
  // Fase 7 B3: 'terceiro' = anúncio de quem paga a Lorflux; 'promocao' = divulgação
  // das produções da própria Lorflux (não gera receita, não entra no pool de
  // royalties). Anúncios antigos, sem o campo, valem como 'terceiro'.
  tipo: { type: String, enum: ['terceiro', 'promocao'], default: 'terceiro' },
  isActive: { type: Boolean, default: true },
  impressions: { type: Number, default: 0 },
  clicks: { type: Number, default: 0 },
  startsAt: { type: Date },
  endsAt: { type: Date }
}, { timestamps: true });

module.exports = mongoose.model('Ad', AdSchema);
