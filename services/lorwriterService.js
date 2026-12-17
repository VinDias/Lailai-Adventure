/**
 * Armazenamento do Lorwriter no servidor da Lorflux (Fase 8, frente 3, parte 1).
 * Cumpre o contrato do `lorfluxAdapter` do Lorwriter (docs/lorflux-integration.md,
 * seções 5, 9 e 11) do lado do servidor:
 *
 * - IDENTIDADE só da sessão: `donoId` é o `req.user.id` validado pelo
 *   `verifyToken`. Nenhuma função aqui lê dono, estúdio ou id de conta do corpo.
 * - ISOLAMENTO: toda consulta e toda escrita leva `ownerId`. Projeto, capítulo
 *   ou registro de outro autor responde 404 igual ao que não existe, sem
 *   confirmar que existe. Administrador não tem acesso especial.
 * - LIMITE de 20 projetos por autor (tudo menos `deleted`), conferido de novo
 *   depois de criar para duas criações simultâneas não furarem o teto.
 * - AUDITORIA da exclusão: o registro nasce ANTES de qualquer conteúdo sair, e
 *   a exclusão pode ser repetida se falhar no meio.
 * - CONCORRÊNCIA: a gravação do projeto exige `doc_version` (a versão de que a
 *   aba partiu); versão velha = 409, nunca sobrescreve em silêncio.
 */
const crypto = require('crypto');
const mongoose = require('mongoose');
const {
  LorwriterProjeto, LorwriterRevisao, LorwriterComentario, LorwriterPersonagem,
  LorwriterLocal, LorwriterOutline, LorwriterMix, LorwriterExclusaoLog, TIPOS,
} = require('../models/Lorwriter');

const LIMITE_PROJETOS = 20;
const MAX_CONTEUDO = 5000000;
const MAX_REVISOES_POR_PROJETO = 100;
const MAX_MIX_POR_AUTOR = 50;
const MAX_MIX_BYTES = 2000000;
const VAZIAS = ['deleted', 'deleting'];

function erro(status, mensagem, extra = {}) {
  const e = new Error(mensagem);
  e.status = status;
  Object.assign(e, extra);
  return e;
}

function idValido(v) {
  return typeof v === 'string' && /^[0-9a-f]{24}$/i.test(v);
}
function oid(v, mensagem = 'Registro não encontrado.') {
  if (!idValido(v)) throw erro(404, mensagem);
  return new mongoose.Types.ObjectId(v);
}
function dono(donoId) {
  if (!idValido(String(donoId || ''))) throw erro(401, 'Sessão não identificada.');
  return new mongoose.Types.ObjectId(String(donoId));
}

/** O que o Lorwriter espera de cada registro: `id`, `created_by_id` e as datas. */
function paraLorwriter(doc, { semPesados = false } = {}) {
  if (!doc) return doc;
  const o = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
  const { _id, ownerId, createdAt, updatedAt, __v, ...resto } = o;
  if (semPesados) { delete resto.content; delete resto.title_page; delete resto.revision_state; }
  if (resto.project_id) resto.project_id = String(resto.project_id);
  return { id: String(_id), created_by_id: String(ownerId), created_date: createdAt, updated_date: updatedAt, ...resto };
}

// ---------------------------------------------------------------- validação

/** Aplica a especificação de campos ao corpo; ignora tudo que ela não lista. */
function validar(spec, corpo, { criando }) {
  if (!corpo || typeof corpo !== 'object' || Array.isArray(corpo)) throw erro(400, 'Corpo do pedido inválido.');
  const saida = {};
  for (const [campo, regra] of Object.entries(spec)) {
    const v = corpo[campo];
    if (v === undefined || v === null) {
      if (criando && regra.obrigatorio) throw erro(400, `Campo obrigatório: ${campo}.`);
      continue;
    }
    if (regra.tipo === 'texto') {
      if (typeof v !== 'string') throw erro(400, `Campo ${campo} deve ser texto.`);
      if (regra.obrigatorio && !v.trim()) throw erro(400, `Campo obrigatório: ${campo}.`);
      if (v.length > (regra.max ?? 10000)) throw erro(413, `Campo ${campo} excede o tamanho máximo.`);
      saida[campo] = v;
    } else if (regra.tipo === 'numero') {
      if (typeof v !== 'number' || !Number.isFinite(v)) throw erro(400, `Campo ${campo} deve ser número.`);
      saida[campo] = v;
    } else if (regra.tipo === 'enum') {
      if (!regra.valores.includes(v)) throw erro(400, `Valor inválido em ${campo}.`);
      saida[campo] = v;
    }
  }
  return saida;
}

const T = (max, obrigatorio = false) => ({ tipo: 'texto', max, obrigatorio });
const N = { tipo: 'numero' };
const E = (valores) => ({ tipo: 'enum', valores });

const SPEC_PROJETO = {
  title: T(200), type: E(TIPOS), content: T(MAX_CONTEUDO), title_page: T(50000),
  // A trava de revisão guarda uma cópia do texto inteiro (lockedSnapshot).
  revision_state: T(MAX_CONTEUDO), logline: T(2000), word_count: N, char_count: N, daily_goal: N,
};
// O que uma gravação pode mudar. O tipo entra: o autor alterna Roteiro e Texto no editor.
const EDITAVEIS_PROJETO = ['title', 'type', 'content', 'title_page', 'revision_state', 'logline', 'word_count', 'char_count', 'daily_goal'];

const FILHOS = {
  revisoes: { Model: LorwriterRevisao, spec: { content: T(MAX_CONTEUDO, true), doc_type: E(TIPOS), title: T(200), word_count: N, char_count: N }, max: null, editavel: false },
  comentarios: {
    Model: LorwriterComentario, max: 2000, editavel: true,
    spec: {
      block_id: T(200), anchor_start: N, anchor_end: N, quoted_text: T(5000),
      comment_type: E(['comment', 'review']), body: T(10000, true),
      status: E(['open', 'in_review', 'resolved', 'reopened']), parent_comment_id: T(40), author_name: T(200),
    },
  },
  personagens: { Model: LorwriterPersonagem, max: 500, editavel: true, spec: { name: T(200, true), description: T(20000), role: E(['protagonist', 'antagonist', 'supporting', 'minor']) } },
  locais: { Model: LorwriterLocal, max: 500, editavel: true, spec: { name: T(200, true), description: T(20000) } },
  outline: { Model: LorwriterOutline, max: 1000, editavel: true, spec: { title: T(200, true), summary: T(20000), kind: E(['act', 'scene', 'beat', 'chapter']), order: N } },
};
function filhoDe(nome) {
  const f = FILHOS[nome];
  if (!f) throw erro(404, 'Recurso não encontrado.');
  return f;
}

// ----------------------------------------------------------------- projetos

async function contarUsados(donoId) {
  return LorwriterProjeto.countDocuments({ ownerId: donoId, status: { $ne: 'deleted' } });
}

async function cota(donoId) {
  const d = dono(donoId);
  const usados = await contarUsados(d);
  return { used: usados, limit: LIMITE_PROJETOS, atLimit: usados >= LIMITE_PROJETOS };
}

async function listarProjetos(donoId) {
  const d = dono(donoId);
  const itens = await LorwriterProjeto.find({ ownerId: d, status: { $nin: VAZIAS } })
    .select('-content -title_page -revision_state').sort({ last_modified: -1 }).limit(50).lean();
  return { items: itens.map(p => paraLorwriter(p)), ...(await cota(d)) };
}

/** Projeto do autor, ou 404 igual ao de quem não existe. `incluirVazios`: lápide e em exclusão. */
async function projetoDoDono(donoId, projetoId, { incluirVazios = false } = {}) {
  const d = dono(donoId);
  const filtro = { _id: oid(projetoId, 'Projeto não encontrado.'), ownerId: d };
  if (!incluirVazios) filtro.status = { $nin: VAZIAS };
  const p = await LorwriterProjeto.findOne(filtro).lean();
  if (!p) throw erro(404, 'Projeto não encontrado.');
  return p;
}

async function obterProjeto(donoId, projetoId) {
  return paraLorwriter(await projetoDoDono(donoId, projetoId));
}

async function criarProjeto(donoId, corpo) {
  const d = dono(donoId);
  const dados = validar(SPEC_PROJETO, corpo, { criando: true });
  if (!dados.type) throw erro(400, 'Tipo de projeto inválido.');
  if (!dados.content) throw erro(400, 'Conteúdo do projeto ausente.');
  dados.title = (dados.title || '').trim() || 'Untitled';

  const usados = await contarUsados(d);
  if (usados >= LIMITE_PROJETOS) throw erro(409, 'Limite de projetos atingido.', { code: 'LIMIT_REACHED', used: usados, limit: LIMITE_PROJETOS });

  const storageId = crypto.randomUUID();
  const criado = await LorwriterProjeto.create({
    ...dados, ownerId: d, storage_id: storageId, storage_path: `lorwriter/${d}/${storageId}`,
    last_modified: new Date(), status: 'active', doc_version: 1,
  });

  // Duas criações simultâneas podem passar da primeira conferência: fica quem
  // chegou antes (criação mais antiga), e cada pedido desfaz só o próprio.
  const ordem = await LorwriterProjeto.find({ ownerId: d, status: { $ne: 'deleted' } })
    .select('_id').sort({ createdAt: 1, _id: 1 }).lean();
  const sobra = ordem.slice(LIMITE_PROJETOS);
  if (sobra.some(x => String(x._id) === String(criado._id))) {
    await LorwriterProjeto.deleteOne({ _id: criado._id, ownerId: d });
    throw erro(409, 'Limite de projetos atingido.', { code: 'LIMIT_REACHED', used: LIMITE_PROJETOS, limit: LIMITE_PROJETOS });
  }
  return { project: paraLorwriter(criado), used: Math.min(ordem.length, LIMITE_PROJETOS), limit: LIMITE_PROJETOS };
}

/**
 * Grava o projeto. `doc_version` é a versão que a aba leu: se outra aba ou
 * aparelho gravou depois, 409 com a versão atual, e nada é sobrescrito.
 */
async function gravarProjeto(donoId, projetoId, corpo) {
  const d = dono(donoId);
  const id = oid(projetoId, 'Projeto não encontrado.');
  if (!corpo || typeof corpo !== 'object') throw erro(400, 'Corpo do pedido inválido.');
  const versao = corpo.doc_version;
  if (!Number.isInteger(versao) || versao < 1) {
    throw erro(428, 'Informe a versão do documento (doc_version) em que a alteração se baseia.', { code: 'VERSION_REQUIRED' });
  }
  const dados = validar(SPEC_PROJETO, corpo, { criando: false });
  const mudar = {};
  for (const c of EDITAVEIS_PROJETO) if (dados[c] !== undefined) mudar[c] = dados[c];
  if (mudar.title !== undefined) mudar.title = mudar.title.trim() || 'Untitled';
  if (corpo.status !== undefined) {
    if (!['active', 'archived'].includes(corpo.status)) throw erro(400, 'Estado inválido: para excluir use a exclusão.');
    mudar.status = corpo.status;
  }
  mudar.last_modified = new Date();

  const atualizado = await LorwriterProjeto.findOneAndUpdate(
    { _id: id, ownerId: d, status: { $in: ['active', 'archived'] }, doc_version: versao },
    { $set: mudar, $inc: { doc_version: 1 } },
    { new: true }
  );
  if (atualizado) return paraLorwriter(atualizado);

  const atual = await LorwriterProjeto.findOne({ _id: id, ownerId: d, status: { $nin: VAZIAS } }).select('doc_version').lean();
  if (!atual) throw erro(404, 'Projeto não encontrado.');
  throw erro(409, 'O projeto foi alterado em outra aba ou aparelho. Recarregue antes de gravar.', { code: 'VERSION_CONFLICT', doc_version: atual.doc_version });
}

const MODELOS_FILHOS = () => Object.values(FILHOS).map(f => f.Model);

/**
 * Exclusão com trilha: o registro de auditoria nasce antes de qualquer coisa
 * sair, o projeto passa a `deleting` (ainda conta no limite), os registros dele
 * são apagados e só então vira lápide (`deleted`, libera a vaga). Repetível.
 */
async function excluirProjeto(donoId, projetoId, { confirm } = {}) {
  const d = dono(donoId);
  if (confirm !== true) throw erro(400, 'Confirmação explícita necessária para excluir o projeto.');
  const id = oid(projetoId, 'Projeto não encontrado.');
  const projeto = await LorwriterProjeto.findOne({ _id: id, ownerId: d }).lean();
  if (!projeto) throw erro(404, 'Projeto não encontrado.');

  if (projeto.status === 'deleted') {
    const feito = await LorwriterExclusaoLog.findOne({ project_id: String(id), author_id: String(d), status: 'completed' }).sort({ createdAt: -1 }).lean();
    return { alreadyDeleted: true, freed: true, log: feito ? logParaCliente(feito) : null, ...(await cota(d)) };
  }

  let log = await LorwriterExclusaoLog.findOne({ project_id: String(id), author_id: String(d), status: { $in: ['requested', 'processing', 'failed'] } }).sort({ createdAt: -1 });
  if (log) {
    log.attempts += 1; log.status = 'processing'; log.falhas = [];
    await log.save();
  } else {
    log = await LorwriterExclusaoLog.create({
      operation_id: crypto.randomUUID(), author_id: String(d), project_id: String(id),
      project_title: projeto.title, doc_type: projeto.type, requested_at: new Date(), status: 'processing',
    });
  }

  await LorwriterProjeto.updateOne({ _id: id, ownerId: d }, { $set: { status: 'deleting' }, $inc: { doc_version: 1 } });

  const removidos = {};
  const falhas = [];
  for (const [nome, f] of Object.entries(FILHOS)) {
    try {
      const r = await f.Model.deleteMany({ ownerId: d, project_id: id });
      removidos[nome] = r.deletedCount;
    } catch (e) {
      falhas.push(`${nome}: ${e.message}`);
    }
  }

  if (falhas.length) {
    log.status = 'failed'; log.falhas = falhas; log.removed = removidos;
    await log.save();
    throw erro(500, 'A exclusão não terminou. Tente de novo.', { log: logParaCliente(log.toObject()) });
  }

  await LorwriterProjeto.updateOne(
    { _id: id, ownerId: d },
    { $set: { status: 'deleted', content: '', title_page: '', revision_state: '', logline: '' }, $inc: { doc_version: 1 } }
  );
  log.status = 'completed'; log.completed_at = new Date(); log.removed = removidos;
  log.audit_report = [
    `EXCLUSAO_PROJETO_${id}`, `Operacao: ${log.operation_id}`, `Projeto: ${projeto.title}`,
    `Autor (ID da conta): ${d}`, `Tipo de documento: ${projeto.type}`,
    `Solicitado em: ${log.requested_at.toISOString()}`, `Concluido em: ${log.completed_at.toISOString()}`,
    `Tentativas: ${log.attempts}`, `Registros removidos: ${JSON.stringify(removidos)}`,
    'Motivo: exclusao solicitada pelo autor',
  ].join('\n');
  await log.save();
  return { log: logParaCliente(log.toObject()), ...(await cota(d)) };
}

/** O autor vê só o resumo da própria exclusão; o relatório fica no servidor. */
function logParaCliente(l) {
  return { operation_id: l.operation_id, project_id: l.project_id, status: l.status, completed_at: l.completed_at, attempts: l.attempts };
}

// ------------------------------------------------------------------- filhos

/** `limit` do pedido: inteiro positivo até o teto do recurso; qualquer outra coisa usa o padrão. */
function limiteDaLista(pedido, padrao, teto) {
  const n = typeof pedido === 'string' && /^\d{1,5}$/.test(pedido) ? Number(pedido) : 0;
  return n > 0 ? Math.min(n, teto) : padrao;
}

async function listarFilhos(donoId, projetoId, nome, { limit } = {}) {
  const f = filhoDe(nome);
  const d = dono(donoId);
  const p = await projetoDoDono(d, projetoId);
  const limite = nome === 'revisoes'
    ? limiteDaLista(limit, 30, MAX_REVISOES_POR_PROJETO)
    : limiteDaLista(limit, 200, f.max);
  const ordem = nome === 'outline' ? { order: 1, _id: 1 } : { createdAt: -1, _id: -1 };
  const itens = await f.Model.find({ ownerId: d, project_id: p._id }).sort(ordem).limit(limite).lean();
  return { items: itens.map(i => paraLorwriter(i)) };
}

async function criarFilho(donoId, projetoId, nome, corpo) {
  const f = filhoDe(nome);
  const d = dono(donoId);
  const p = await projetoDoDono(d, projetoId);
  const dados = validar(f.spec, corpo, { criando: true });
  if (f.max) {
    const total = await f.Model.countDocuments({ ownerId: d, project_id: p._id });
    if (total >= f.max) throw erro(409, `Limite de ${f.max} registros neste projeto.`, { code: 'LIMIT_REACHED' });
  }
  const criado = await f.Model.create({ ...dados, ownerId: d, project_id: p._id });
  if (nome === 'revisoes') {
    // Histórico com teto: passou de 100, as mais antigas saem.
    const excesso = await f.Model.find({ ownerId: d, project_id: p._id }).sort({ createdAt: -1, _id: -1 }).skip(MAX_REVISOES_POR_PROJETO).select('_id').lean();
    if (excesso.length) await f.Model.deleteMany({ ownerId: d, project_id: p._id, _id: { $in: excesso.map(x => x._id) } });
  }
  return paraLorwriter(criado);
}

async function alterarFilho(donoId, projetoId, nome, itemId, corpo) {
  const f = filhoDe(nome);
  if (!f.editavel) throw erro(404, 'Recurso não encontrado.');
  const d = dono(donoId);
  const p = await projetoDoDono(d, projetoId);
  const dados = validar(f.spec, corpo, { criando: false });
  if (Object.keys(dados).length === 0) throw erro(400, 'Nada para alterar.');
  const r = await f.Model.findOneAndUpdate({ _id: oid(itemId), ownerId: d, project_id: p._id }, { $set: dados }, { new: true });
  if (!r) throw erro(404, 'Registro não encontrado.');
  return paraLorwriter(r);
}

async function removerFilho(donoId, projetoId, nome, itemId) {
  const f = filhoDe(nome);
  const d = dono(donoId);
  const p = await projetoDoDono(d, projetoId);
  const id = oid(itemId);
  const r = await f.Model.findOneAndDelete({ _id: id, ownerId: d, project_id: p._id });
  if (!r) throw erro(404, 'Registro não encontrado.');
  // Apagar o comentário raiz leva as respostas dele.
  if (nome === 'comentarios') await f.Model.deleteMany({ ownerId: d, project_id: p._id, parent_comment_id: String(id) });
  return { success: true };
}

async function podarRevisoes(donoId, projetoId, ids) {
  const d = dono(donoId);
  const p = await projetoDoDono(d, projetoId);
  if (!Array.isArray(ids) || ids.length > 500 || !ids.every(idValido)) throw erro(400, 'Lista de revisões inválida.');
  if (!ids.length) return { deleted: 0 };
  const r = await LorwriterRevisao.deleteMany({ ownerId: d, project_id: p._id, _id: { $in: ids.map(i => new mongoose.Types.ObjectId(i)) } });
  return { deleted: r.deletedCount };
}

async function reordenarOutline(donoId, projetoId, itens) {
  const d = dono(donoId);
  const p = await projetoDoDono(d, projetoId);
  if (!Array.isArray(itens) || itens.length > 1000) throw erro(400, 'Lista de itens inválida.');
  for (const i of itens) {
    if (!i || !idValido(i.id) || typeof i.order !== 'number' || !Number.isFinite(i.order)) throw erro(400, 'Lista de itens inválida.');
  }
  // Um item que não é do autor (ou de outro projeto dele) derruba o pedido inteiro, sem gravar nada.
  const achados = await LorwriterOutline.countDocuments({ ownerId: d, project_id: p._id, _id: { $in: itens.map(i => i.id) } });
  if (achados !== new Set(itens.map(i => i.id)).size) throw erro(404, 'Registro não encontrado.');
  if (itens.length) {
    await LorwriterOutline.bulkWrite(itens.map(i => ({
      updateOne: { filter: { _id: new mongoose.Types.ObjectId(i.id), ownerId: d, project_id: p._id }, update: { $set: { order: i.order } } },
    })));
  }
  return { success: true };
}

// ---------------------------------------------------------------- Open Mix

const SPEC_MIX = { name: T(200, true), aliases: T(100000) };
const LISTAS_MIX = ['documents', 'analyzed', 'review', 'terms', 'removed_terms', 'custom_categories'];

function validarMix(corpo, { criando }) {
  const dados = validar(SPEC_MIX, corpo, { criando });
  for (const l of LISTAS_MIX) {
    if (corpo[l] === undefined) continue;
    if (!Array.isArray(corpo[l])) throw erro(400, `Campo ${l} deve ser uma lista.`);
    dados[l] = corpo[l];
  }
  if (JSON.stringify(dados).length > MAX_MIX_BYTES) throw erro(413, 'Produção excede o tamanho máximo.');
  return dados;
}

async function listarMix(donoId) {
  const d = dono(donoId);
  const itens = await LorwriterMix.find({ ownerId: d }).sort({ updatedAt: -1 }).limit(50).lean();
  return { items: itens.map(i => paraLorwriter(i)) };
}

async function criarMix(donoId, corpo) {
  const d = dono(donoId);
  const dados = validarMix(corpo, { criando: true });
  if (await LorwriterMix.countDocuments({ ownerId: d }) >= MAX_MIX_POR_AUTOR) {
    throw erro(409, `Limite de ${MAX_MIX_POR_AUTOR} produções.`, { code: 'LIMIT_REACHED' });
  }
  return paraLorwriter(await LorwriterMix.create({ ...dados, ownerId: d }));
}

/** Mesma regra do projeto: duas abas na mesma produção não se sobrescrevem. */
async function alterarMix(donoId, mixId, corpo) {
  const d = dono(donoId);
  const id = oid(mixId);
  if (!corpo || typeof corpo !== 'object') throw erro(400, 'Corpo do pedido inválido.');
  const versao = corpo.doc_version;
  if (!Number.isInteger(versao) || versao < 1) {
    throw erro(428, 'Informe a versão da produção (doc_version) em que a alteração se baseia.', { code: 'VERSION_REQUIRED' });
  }
  const dados = validarMix(corpo, { criando: false });
  if (!Object.keys(dados).length) throw erro(400, 'Nada para alterar.');
  const r = await LorwriterMix.findOneAndUpdate(
    { _id: id, ownerId: d, doc_version: versao }, { $set: dados, $inc: { doc_version: 1 } }, { new: true }
  );
  if (r) return paraLorwriter(r);
  const atual = await LorwriterMix.findOne({ _id: id, ownerId: d }).select('doc_version').lean();
  if (!atual) throw erro(404, 'Registro não encontrado.');
  throw erro(409, 'A produção foi alterada em outra aba ou aparelho. Recarregue antes de gravar.', { code: 'VERSION_CONFLICT', doc_version: atual.doc_version });
}

async function removerMix(donoId, mixId) {
  const d = dono(donoId);
  const r = await LorwriterMix.findOneAndDelete({ _id: oid(mixId), ownerId: d });
  if (!r) throw erro(404, 'Registro não encontrado.');
  return { success: true };
}

module.exports = {
  LIMITE_PROJETOS, MAX_REVISOES_POR_PROJETO, MAX_CONTEUDO, MODELOS_FILHOS,
  cota, listarProjetos, obterProjeto, criarProjeto, gravarProjeto, excluirProjeto,
  listarFilhos, criarFilho, alterarFilho, removerFilho, podarRevisoes, reordenarOutline,
  listarMix, criarMix, alterarMix, removerMix,
};
