const mongoose = require('mongoose');

// Fase 7 B3: receita do Google AdSense de um mês, informada pelo admin (o
// Google só entrega por API depois da aprovação). Em centavos inteiros.
// Entra no repasse como bloco próprio: 60% autores / 40% Lorflux, rateio entre
// canais pela mesma base de pontos do pool mensal.
const AdsenseReceitaSchema = new mongoose.Schema({
  period: { type: String, required: true, unique: true, match: /^\d{4}-\d{2}$/ }, // 'YYYY-MM'
  valorCents: { type: Number, required: true, min: 0, validate: Number.isInteger },
  observacao: { type: String, default: '', maxlength: 300 },
  informadoPor: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });

module.exports = mongoose.model('AdsenseReceita', AdsenseReceitaSchema);
