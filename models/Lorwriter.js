/**
 * Armazenamento do Lorwriter no servidor da Lorflux (Fase 8, frente 3).
 *
 * Os nomes dos campos seguem os do Lorwriter (snake_case: `project_id`,
 * `parent_comment_id`...), porque o adaptador do Lorwriter no modo `lorflux`
 * (docs/lorflux-integration.md, seção 5) só traduz chamadas, sem renomear dados.
 *
 * Regra que vale para todos: TODO registro tem `ownerId` (o `_id` da conta, vindo
 * SEMPRE da sessão validada no servidor, nunca do corpo do pedido) e toda
 * consulta o inclui. Não existe consulta por administrador: o admin da Lorflux
 * não lê projeto de autor (requisito 6 da seção 11 do documento do Lorwriter).
 * Ver services/lorwriterService.js.
 */
const mongoose = require('mongoose');

const { ObjectId } = mongoose.Schema.Types;
const TIPOS = ['screenplay', 'novel', 'rich_text', 'comic'];

const Projeto = new mongoose.Schema({
  ownerId: { type: ObjectId, ref: 'User', required: true, index: true },
  title: { type: String, required: true, maxlength: 200 },
  type: { type: String, enum: TIPOS, required: true },
  content: { type: String, default: '' },
  title_page: { type: String, default: '' },
  revision_state: { type: String, default: '' },
  logline: { type: String, default: '' },
  word_count: { type: Number, default: 0 },
  char_count: { type: Number, default: 0 },
  daily_goal: { type: Number, default: 500 },
  last_modified: { type: Date, default: Date.now },
  storage_id: { type: String, required: true },
  storage_path: { type: String, default: '' },
  // active e archived contam para o limite; deleting conta até a limpeza terminar;
  // deleted é a lápide e libera a vaga.
  status: { type: String, enum: ['active', 'archived', 'deleting', 'deleted'], default: 'active' },
  // Concorrência entre abas e aparelhos: toda gravação diz de qual versão partiu.
  doc_version: { type: Number, default: 1 },
}, { timestamps: true });
Projeto.index({ ownerId: 1, status: 1, last_modified: -1 });

function filho(campos) {
  const s = new mongoose.Schema({
    ownerId: { type: ObjectId, ref: 'User', required: true },
    project_id: { type: ObjectId, ref: 'LorwriterProjeto', required: true },
    ...campos,
  }, { timestamps: true });
  s.index({ ownerId: 1, project_id: 1, createdAt: -1 });
  return s;
}

const Revisao = filho({
  content: { type: String, required: true },
  doc_type: { type: String, enum: TIPOS },
  title: { type: String, default: '' },
  word_count: { type: Number, default: 0 },
  char_count: { type: Number, default: 0 },
});

const Comentario = filho({
  block_id: { type: String, default: '' },
  anchor_start: { type: Number, default: 0 },
  anchor_end: { type: Number, default: 0 },
  quoted_text: { type: String, default: '' },
  comment_type: { type: String, enum: ['comment', 'review'], default: 'comment' },
  body: { type: String, required: true },
  status: { type: String, enum: ['open', 'in_review', 'resolved', 'reopened'], default: 'open' },
  parent_comment_id: { type: String, default: '' },
  author_name: { type: String, default: '' },
});

const Personagem = filho({
  name: { type: String, required: true },
  description: { type: String, default: '' },
  role: { type: String, enum: ['protagonist', 'antagonist', 'supporting', 'minor'], default: 'supporting' },
});

const Local = filho({
  name: { type: String, required: true },
  description: { type: String, default: '' },
});

const Outline = filho({
  title: { type: String, required: true },
  summary: { type: String, default: '' },
  kind: { type: String, enum: ['act', 'scene', 'beat', 'chapter'], default: 'scene' },
  order: { type: Number, default: 0 },
});

// Open Mix: a produção (episódios, revisão da decupagem, dicionários). Não tem
// `project_id`: reúne vários documentos do mesmo autor.
const Mix = new mongoose.Schema({
  ownerId: { type: ObjectId, ref: 'User', required: true, index: true },
  name: { type: String, required: true, maxlength: 200 },
  documents: { type: [mongoose.Schema.Types.Mixed], default: [] },
  analyzed: { type: [mongoose.Schema.Types.Mixed], default: [] },
  review: { type: [mongoose.Schema.Types.Mixed], default: [] },
  terms: { type: [mongoose.Schema.Types.Mixed], default: [] },
  removed_terms: { type: [mongoose.Schema.Types.Mixed], default: [] },
  custom_categories: { type: [mongoose.Schema.Types.Mixed], default: [] },
  aliases: { type: String, default: '' },
  doc_version: { type: Number, default: 1 },
}, { timestamps: true });

// Trilha da exclusão, escrita ANTES de qualquer conteúdo sair. Só o servidor lê;
// nenhuma rota devolve estes registros a autor nem a administrador.
const ExclusaoLog = new mongoose.Schema({
  operation_id: { type: String, required: true },
  author_id: { type: String, required: true, index: true },
  project_id: { type: String, required: true, index: true },
  project_title: String,
  doc_type: String,
  requested_at: Date,
  completed_at: Date,
  status: { type: String, enum: ['requested', 'processing', 'completed', 'failed'], default: 'requested' },
  attempts: { type: Number, default: 1 },
  removed: { type: mongoose.Schema.Types.Mixed, default: {} },
  falhas: { type: [String], default: [] },
  audit_report: String,
}, { timestamps: true });

module.exports = {
  LorwriterProjeto: mongoose.models.LorwriterProjeto || mongoose.model('LorwriterProjeto', Projeto),
  LorwriterRevisao: mongoose.models.LorwriterRevisao || mongoose.model('LorwriterRevisao', Revisao),
  LorwriterComentario: mongoose.models.LorwriterComentario || mongoose.model('LorwriterComentario', Comentario),
  LorwriterPersonagem: mongoose.models.LorwriterPersonagem || mongoose.model('LorwriterPersonagem', Personagem),
  LorwriterLocal: mongoose.models.LorwriterLocal || mongoose.model('LorwriterLocal', Local),
  LorwriterOutline: mongoose.models.LorwriterOutline || mongoose.model('LorwriterOutline', Outline),
  LorwriterMix: mongoose.models.LorwriterMix || mongoose.model('LorwriterMix', Mix),
  LorwriterExclusaoLog: mongoose.models.LorwriterExclusaoLog || mongoose.model('LorwriterExclusaoLog', ExclusaoLog),
  TIPOS,
};
