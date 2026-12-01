const mongoose = require('mongoose');
const { isSlugValido } = require('../utils/tagsVocabulario');

// Tags internas do algoritmo de recomendação (Fase 4, Bloco 4, Etapa 5 do PDF
// do cliente) — alimentam a Afinidade calculada por leitor e NUNCA são
// exibidas na UI (o campo `genre` continua sendo o rótulo visível ao leitor).
// 0 tags = obra antiga ainda sem curadoria.
//
// Fase 5, Bloco 2, Task 2 (PDF "Sistema de tags dos autores e do usuário",
// 31/08 — SUPERA o desenho de tags do Bloco 4): o mínimo de 5 é REVOGADO —
// autor escolhe até 8 tags que representam a obra de verdade, todas do
// vocabulário fechado de 19 slugs (utils/tagsVocabulario.js), Master corrige.
// Efeito colateral aceito e registrado na spec (rev.3, "Cardinalidade ×
// algoritmo"): `temaForte` do algoritmo de recomendação dispara mais fácil
// com conjuntos pequenos (1 tag × 1 tag igual = 100% > 50% = conflito).
//
// Normalização (trim, minúsculas, dedupe) fica no SETTER — não em
// pre('validate'), que só roda em .save()/.create(). As rotas de série usam
// findByIdAndUpdate(..., { runValidators: true }) no PUT: isso aplica o
// setter no cast do update (confirmado: setters de SchemaType rodam no
// castUpdate do Mongoose), mas NÃO dispara hooks de documento como
// pre('validate'). Por isso o setter cobre os dois caminhos (create e
// update) e o validator abaixo — esse sim honrado por runValidators — checa
// a contagem final e recusa itens vazios.
function normalizeTags(tags) {
  if (!Array.isArray(tags)) return tags;
  const vistas = new Set();
  const normalizadas = [];
  for (const tag of tags) {
    const limpa = typeof tag === 'string' ? tag.trim().toLowerCase() : tag;
    // Mantém string vazia na lista (não descarta em silêncio) para o
    // validator recusar com mensagem clara, em vez de mascarar erro de
    // digitação do admin.
    if (limpa === '') { normalizadas.push(limpa); continue; }
    if (!vistas.has(limpa)) { vistas.add(limpa); normalizadas.push(limpa); }
  }
  return normalizadas;
}

function validateTags(tags) {
  if (!Array.isArray(tags)) return false;
  if (tags.length === 0) return true;
  if (tags.length > 8) return false;
  return tags.every((t) => isSlugValido(t));
}

const SeriesSchema = new mongoose.Schema({
  title: { type: String, required: true },
  // Required só quando a obra vai ao ar: o portal do ilustrador (Fase 5
  // Bloco 1) cria série em draft sem gênero — o Master preenche na
  // aprovação. Publicar sem gênero continua barrado pelo required condicional.
  genre: { type: String, required: function () { return this.isPublished === true; } },
  description: { type: String },
  cover_image: { type: String },
  // Fase 7, frente B, item 2: capa da obra por idioma. Sem a do idioma do
  // leitor, vale `cover_image` (a original).
  coverByLang: {
    pt: { type: String, default: '' },
    en: { type: String, default: '' },
    es: { type: String, default: '' },
    zh: { type: String, default: '' }
  },
  isPremium: { type: Boolean, default: false },
  content_type: { type: String, enum: ['hqcine', 'vcine', 'hiqua'], required: true },
  order_index: { type: Number, default: 0 },
  isPublished: { type: Boolean, default: false },
  // Fase 7, frente C (Bilhete de Cinema). Tudo opcional; só admin escreve
  // (services/bilheteService.js valida). `isFechada`: a obra está completa,
  // só obra fechada vende bilhete. `bilhetePrecoCents`: preço do bilhete em
  // centavos de real; null = a obra não vende bilhete. `isOriginal`: selo
  // "Lorflux Original" (obra própria, não sai do catálogo). `licencaAte`: fim
  // do contrato de obra licenciada (nunca em Original); 15 dias antes quem
  // comprou o bilhete é avisado, uma vez (`avisoSaidaEnviadoEm`).
  isFechada: { type: Boolean, default: false },
  bilhetePrecoCents: { type: Number, default: null },
  isOriginal: { type: Boolean, default: false },
  licencaAte: { type: Date, default: null },
  avisoSaidaEnviadoEm: { type: Date, default: null },
  // Classificação sugerida pelo ilustrador no portal (Fase 5 Bloco 1) — vira
  // oficial (content_rating) só no Bloco 2.
  content_rating_sugerida: { type: String, enum: ['kids', 'teen', 'young'], default: null },
  // Classificação etária OFICIAL (Fase 5 Bloco 2) — só o Master define, na
  // aprovação da Fila (T6) ou no admin. NENHUMA rota escreve neste campo
  // ainda nesta task (T1 só cria o campo); a exigência "aprovar → obrigatório"
  // mora NA ROTA do aprovar, nunca no service compartilhado (applySeriesUpdate)
  // — o PUT admin continua publicando sem rating (fail-safe do filtro T4/T5 +
  // badge "não classificadas" cobrem o acervo). Semântica do filtro é
  // POSITIVA (kids/teen/young): null OU campo ausente (acervo pré-B2) contam
  // como "não classificada" e só aparecem para young — nunca precisou de
  // migração de dado para o default null cobrir o acervo existente.
  content_rating: { type: String, enum: ['kids', 'teen', 'young'], default: null },
  // Marcador de "Enviar para aprovação" do portal (Fase 5 Bloco 1): não-null
  // = aguardando revisão do Master; a Fila de Aprovação lista só séries com
  // este campo preenchido e ainda não publicadas.
  submittedAt: { type: Date, default: null },
  // Dia da semana de lançamento (0=domingo) — alimenta a Agenda
  releaseDay: { type: Number, min: 0, max: 6, default: null },
  // Canal do ilustrador (Fase 3): agrupa a obra no relatório de royalties.
  channelId: { type: mongoose.Schema.Types.ObjectId, ref: 'Channel' },
  // Tags internas do algoritmo (Bloco 4) — só admin escreve, nunca exibidas
  // ao leitor. Ver normalizeTags/validateTags acima.
  tags: {
    type: [String],
    default: [],
    set: normalizeTags,
    validate: {
      validator: validateTags,
      message: 'Tags: 0 a 8, todas do vocabulário oficial.',
    },
  },
  // Preenchido automaticamente pelo translationService no save.
  // Título NÃO é traduzido (decisão do cliente).
  translations: {
    en: { genre: String, description: String },
    es: { genre: String, description: String },
    zh: { genre: String, description: String }
  }
}, { timestamps: true });

module.exports = mongoose.model('Series', SeriesSchema);
