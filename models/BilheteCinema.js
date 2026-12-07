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
 * mesmo com a obra no ar. É o que o estorno automático faz: `charge.refunded` no
 * webhook do Stripe chama services/bilheteService.js `revogarPorEstorno`.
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
  // 'duplicado': segundo pagamento da MESMA obra pelo mesmo usuario (duas abas
  // de checkout pagas). Nao da acesso, nao entra no repasse e nao e "estorno":
  // e dinheiro do leitor a devolver no Stripe (ver `registrarCompra`).
  status: { type: String, enum: ['ativo', 'revogado', 'duplicado'], default: 'ativo' },
  revogadoEm: { type: Date, default: null },
  motivoRevogacao: { type: String, default: null },
  duplicadoDe: { type: mongoose.Schema.Types.ObjectId, ref: 'BilheteCinema', default: null },
  // Duplicado: quando o estorno do pagamento chegou (charge.refunded).
  estornadoEm: { type: Date, default: null },
}, { timestamps: true });

// "Esta pessoa tem bilhete desta obra?" (porta de autorização, a cada leitura).
BilheteCinemaSchema.index({ userId: 1, seriesId: 1, status: 1 });
// Uma pessoa, uma obra, UM bilhete ativo: barreira do banco contra a compra
// dupla (duas sessões de checkout pagas). Parcial: revogado, duplicado e conta
// anonimizada (userId null) ficam de fora. CRIA-SE NO START (autoIndex); a
// coleção é nova e vazia, então não há dado que impeça a criação.
BilheteCinemaSchema.index(
  { userId: 1, seriesId: 1 },
  { unique: true, name: 'um_ativo_por_usuario_e_obra', partialFilterExpression: { status: 'ativo', userId: { $type: 'objectId' } } },
);
// Soma do relatório de repasse por canal e período.
BilheteCinemaSchema.index({ channelId: 1, period: 1 });
// Quem avisar quando a obra sai do catálogo.
BilheteCinemaSchema.index({ seriesId: 1, status: 1 });
// Estorno chega pelo payment_intent.
BilheteCinemaSchema.index({ stripePaymentIntentId: 1 }, { sparse: true });

module.exports = mongoose.model('BilheteCinema', BilheteCinemaSchema);
