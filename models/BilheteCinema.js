const mongoose = require('mongoose');

/**
 * Bilhete de Cinema (Fase 7, frente C): compra avulsa de uma obra fechada.
 * Criado SÓ no webhook do Stripe (checkout.session.completed com
 * metadata.tipo === 'bilhete_cinema'), como o Super Reader: sessão criada não
 * é pagamento feito.
 *
 * É um bilhete, não uma posse: o acesso vale enquanto a obra estiver no
 * catálogo (a porta de autorização já exige a obra publicada antes de olhar o
 * bilhete, utils/autorizacaoConteudo.js). `status: 'revogado'` tira o acesso
 * mesmo com a obra no ar; é o PONTO DE EXTENSÃO do estorno (a decisão do
 * cliente sobre os 7 dias de desistência ainda não foi tomada): hoje ninguém
 * revoga sozinho, ver services/bilheteService.js `revogarBilhete`.
 *
 * A divisão 80/20 é calculada e CONGELADA aqui, como no Super Reader.
 */
const BilheteCinemaSchema = new mongoose.Schema({
  // null = compra anonimizada (exclusão de conta, LGPD). O registro contábil
  // do repasse permanece; sem o vínculo pessoal deixa de ser dado pessoal. Um
  // bilhete anonimizado não dá acesso a ninguém.
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  seriesId: { type: mongoose.Schema.Types.ObjectId, ref: 'Series', required: true },
  // Canal do autor no momento da compra: congelado (o relatório soma por ele).
  channelId: { type: mongoose.Schema.Types.ObjectId, ref: 'Channel', required: true },
  amountCents: { type: Number, required: true, min: 1 },
  currency: { type: String, enum: ['brl'], default: 'brl' },
  authorShareCents: { type: Number, required: true },   // 80% congelado
  platformShareCents: { type: Number, required: true }, // o resto (20%)
  stripeSessionId: { type: String, required: true, unique: true },
  stripePaymentIntentId: { type: String, default: null },
  period: { type: String, required: true }, // 'YYYY-MM' (UTC) do pagamento
  status: { type: String, enum: ['ativo', 'revogado'], default: 'ativo' },
  revogadoEm: { type: Date, default: null },
  motivoRevogacao: { type: String, default: null },
}, { timestamps: true });

// "Esta pessoa tem bilhete desta obra?" (porta de autorização, a cada leitura).
BilheteCinemaSchema.index({ userId: 1, seriesId: 1, status: 1 });
// Soma do relatório de repasse por canal e período.
BilheteCinemaSchema.index({ channelId: 1, period: 1 });
// Quem avisar quando a obra sai do catálogo.
BilheteCinemaSchema.index({ seriesId: 1, status: 1 });
// Estorno chega pelo payment_intent.
BilheteCinemaSchema.index({ stripePaymentIntentId: 1 }, { sparse: true });

module.exports = mongoose.model('BilheteCinema', BilheteCinemaSchema);
