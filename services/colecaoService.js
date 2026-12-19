/**
 * Coleções de obras e capítulos (projeto 806283 da 99).
 *
 * Regras que este serviço garante (tests/backend/colecoes*.test.js):
 *  - qualquer usuário cadastrado cria; só o DONO edita, reordena, remove item,
 *    troca ou tira a capa e apaga (o admin só modera: tira a capa ou a coleção);
 *  - o item é uma REFERÊNCIA (obra inteira ou capítulo). A resposta pública traz
 *    título, capa e se é pago, nunca painel, vídeo, legenda ou áudio. Abrir o
 *    item cai no fluxo normal da obra, onde Premium, Bilhete, obra fechada,
 *    classificação etária e controle dos pais continuam valendo: a coleção
 *    nunca libera conteúdo pago;
 *  - item cuja obra ou capítulo foi apagado, despublicado ou está escondido
 *    para este leitor (classificação, tags bloqueadas) não aparece para o
 *    público; para o dono aparece como "indisponível", para ele poder tirar;
 *  - capa: JPG, PNG ou WebP de até 5 MB, conferida pelo conteúdo (não pelo tipo
 *    que o navegador diz), normalizada para JPEG 1200x630, o formato do cartão
 *    do WhatsApp, Instagram, X e Facebook. Mesmo caminho de upload da foto de
 *    perfil (Bunny Storage, utils/bunnyStorage.js).
 */
const mongoose = require('mongoose');
const Colecao = require('../models/Colecao');
const Series = require('../models/Series');
const Episode = require('../models/Episode');
const User = require('../models/User');
const AdminLog = require('../models/AdminLog');
const bunnyStorage = require('../utils/bunnyStorage');
const logger = require('../utils/logger');
const { getFiltroParental, serieVisivelPara } = require('../utils/parentalFilter');

const LIMITES = {
  titulo: 80,
  descricao: 500,
  itens: 200,
  colecoesPorUsuario: 50,
  capaBytes: 5 * 1024 * 1024,
  porPaginaAdmin: 20,
};
const FORMATOS_DE_CAPA = ['jpeg', 'png', 'webp'];
const CAPA_LARGURA = 1200;
const CAPA_ALTURA = 630;

function erro(status, mensagem) {
  const e = new Error(mensagem);
  e.status = status;
  return e;
}

const idValido = (v) => typeof v === 'string' && /^[0-9a-fA-F]{24}$/.test(v);
const limpar = (v) => String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();

function lerTextos(corpo, { parcial }) {
  const out = {};
  if (!parcial || corpo.title !== undefined) {
    if (typeof corpo.title !== 'string' || !limpar(corpo.title)) throw erro(400, 'Dê um título para a coleção.');
    const t = limpar(corpo.title);
    if (t.length > LIMITES.titulo) throw erro(400, `O título pode ter no máximo ${LIMITES.titulo} caracteres.`);
    out.title = t;
  }
  if (corpo.description !== undefined) {
    if (typeof corpo.description !== 'string') throw erro(400, 'Descrição inválida.');
    const d = limpar(corpo.description);
    if (d.length > LIMITES.descricao) throw erro(400, `A descrição pode ter no máximo ${LIMITES.descricao} caracteres.`);
    out.description = d;
  }
  return out;
}

// ─── capa ──────────────────────────────────────────────────────────────────

function armazenamentoPronto() {
  return bunnyStorage.isConfigured() || bunnyStorage.hasTestUploader();
}

/** Confere o arquivo pelo conteúdo e devolve o JPEG 1200x630. Lança 400 se não for imagem aceita. */
async function processarCapa(buffer) {
  const sharp = require('sharp');
  try {
    const base = sharp(buffer, { limitInputPixels: 40e6 });
    const meta = await base.metadata();
    if (!FORMATOS_DE_CAPA.includes(meta.format)) throw new Error('formato');
    return await base
      .rotate() // respeita a orientação EXIF antes de descartá-la
      .resize(CAPA_LARGURA, CAPA_ALTURA, { fit: 'cover' })
      .jpeg({ quality: 82 })
      .toBuffer();
  } catch (e) {
    throw erro(400, 'Envie uma imagem JPG, PNG ou WebP válida.');
  }
}

async function enviarCapa(arquivo, ownerId) {
  if (!armazenamentoPronto()) throw erro(503, 'Armazenamento de imagens não configurado.');
  const jpeg = await processarCapa(arquivo.buffer);
  // Sufixo aleatório: troca de capa gera URL nova (o CDN não serve a antiga).
  const caminho = `lorflux/colecoes/${ownerId}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.jpg`;
  return bunnyStorage.uploadBufferToStorage(jpeg, caminho, 'image/jpeg');
}

/** Apaga do Bunny uma capa do nosso CDN, sem derrubar quem chamou. */
async function apagarCapaSeNossa(url) {
  const caminho = url ? bunnyStorage.caminhoDaUrl(url) : null;
  if (!caminho) return;
  try {
    await bunnyStorage.deleteFromStorage(caminho);
  } catch (e) {
    logger.error(`[Colecao] Não consegui apagar ${caminho} do Bunny`, e);
  }
}

// ─── dono ──────────────────────────────────────────────────────────────────

async function colecaoDoDono(user, id) {
  if (!idValido(id)) throw erro(404, 'Coleção não encontrada.');
  const c = await Colecao.findById(id);
  if (!c) throw erro(404, 'Coleção não encontrada.');
  if (String(c.ownerId) !== String(user.id)) throw erro(403, 'Só quem criou a coleção pode alterá-la.');
  return c;
}

function resumo(c) {
  return { _id: String(c._id), title: c.title, description: c.description || '', cover_image: c.cover_image || '', total: (c.items || []).length };
}

async function listarMinhas(user) {
  const lista = await Colecao.find({ ownerId: user.id }).sort({ updatedAt: -1 }).lean();
  return lista.map(resumo);
}

async function criar(user, corpo, arquivo) {
  const textos = lerTextos(corpo, { parcial: false });
  if ((await Colecao.countDocuments({ ownerId: user.id })) >= LIMITES.colecoesPorUsuario) {
    throw erro(409, `Você já tem ${LIMITES.colecoesPorUsuario} coleções. Apague alguma para criar outra.`);
  }
  const capa = arquivo ? await enviarCapa(arquivo, user.id) : '';
  try {
    const c = await Colecao.create({ ownerId: user.id, ...textos, cover_image: capa });
    return resumo(c);
  } catch (e) {
    await apagarCapaSeNossa(capa);
    throw e;
  }
}

async function atualizar(user, id, corpo, arquivo) {
  const c = await colecaoDoDono(user, id);
  const textos = lerTextos(corpo, { parcial: true });
  const capaAntiga = c.cover_image;
  let capaNova = null;
  if (arquivo) capaNova = await enviarCapa(arquivo, user.id);
  Object.assign(c, textos);
  if (capaNova) c.cover_image = capaNova;
  try {
    await c.save();
  } catch (e) {
    await apagarCapaSeNossa(capaNova);
    throw e;
  }
  if (capaNova) await apagarCapaSeNossa(capaAntiga);
  return resumo(c);
}

async function tirarCapa(user, id) {
  const c = await colecaoDoDono(user, id);
  const antiga = c.cover_image;
  c.cover_image = '';
  await c.save();
  await apagarCapaSeNossa(antiga);
  return resumo(c);
}

async function excluir(user, id) {
  const c = await colecaoDoDono(user, id);
  await c.deleteOne();
  await apagarCapaSeNossa(c.cover_image);
}

/** Adiciona a obra inteira ou um capítulo; o mesmo item não entra duas vezes. */
async function adicionarItem(user, id, corpo) {
  const c = await colecaoDoDono(user, id);
  const tipo = corpo.tipo;
  if (tipo !== 'obra' && tipo !== 'capitulo') throw erro(400, "O item é uma obra ('obra') ou um capítulo ('capitulo').");
  if (!idValido(corpo.seriesId)) throw erro(404, 'Obra não encontrada.');
  const serie = await Series.findById(corpo.seriesId).lean();
  // 404 para apagada, rascunho e escondida pela classificação do leitor: não confirma que existe.
  if (!serie || !serie.isPublished || !(await serieVisivelPara(user, serie))) throw erro(404, 'Obra não encontrada.');

  const item = { tipo, seriesId: serie._id };
  let ja;
  if (tipo === 'capitulo') {
    if (!idValido(corpo.episodeId)) throw erro(404, 'Capítulo não encontrado.');
    const ep = await Episode.findById(corpo.episodeId).select('seriesId status').lean();
    if (!ep || ep.status !== 'published') throw erro(404, 'Capítulo não encontrado.');
    if (String(ep.seriesId) !== String(serie._id)) throw erro(400, 'Este capítulo não é da obra escolhida.');
    item.episodeId = ep._id;
    ja = { $elemMatch: { tipo: 'capitulo', episodeId: ep._id } };
  } else {
    ja = { $elemMatch: { tipo: 'obra', seriesId: serie._id } };
  }
  // Um passo só no banco: o limite e a duplicata não furam com dois pedidos ao mesmo tempo.
  const r = await Colecao.findOneAndUpdate(
    { _id: c._id, items: { $not: ja }, [`items.${LIMITES.itens - 1}`]: { $exists: false } },
    { $push: { items: item } },
    { new: true },
  );
  if (!r) {
    const atual = await Colecao.findById(c._id).select('items').lean();
    if (!atual) throw erro(404, 'Coleção não encontrada.');
    if ((atual.items || []).length >= LIMITES.itens) throw erro(409, `A coleção chegou a ${LIMITES.itens} itens.`);
    throw erro(409, 'Este item já está na coleção.');
  }
  return resumo(r);
}

/** `ordem` = os ids dos itens na ordem nova; tem de ser exatamente os itens que a coleção tem. */
async function reordenar(user, id, ordem) {
  const c = await colecaoDoDono(user, id);
  if (!Array.isArray(ordem) || ordem.some(i => typeof i !== 'string')) throw erro(400, 'Ordem inválida.');
  const atuais = c.items.map(i => String(i._id));
  const igual = ordem.length === atuais.length && new Set(ordem).size === ordem.length && ordem.every(i => atuais.includes(i));
  if (!igual) throw erro(409, 'A coleção mudou. Recarregue e tente de novo.');
  const porId = new Map(c.items.map(i => [String(i._id), i]));
  c.items = ordem.map(i => porId.get(i));
  try {
    await c.save();
  } catch (e) {
    if (e && e.name === 'VersionError') throw erro(409, 'A coleção mudou. Recarregue e tente de novo.');
    throw e;
  }
  return resumo(c);
}

async function removerItem(user, id, itemId) {
  const c = await colecaoDoDono(user, id);
  if (!idValido(itemId)) throw erro(404, 'Item não encontrado.');
  const r = await Colecao.findOneAndUpdate({ _id: c._id, 'items._id': itemId }, { $pull: { items: { _id: itemId } } }, { new: true });
  if (!r) throw erro(404, 'Item não encontrado.');
  return resumo(r);
}

// ─── público ───────────────────────────────────────────────────────────────

/**
 * A tela da coleção. `user` pode ser undefined (visitante). Só sai título, capa
 * e se é pago: nenhum campo de mídia é pedido ao banco.
 */
async function verPublica(user, id) {
  if (!idValido(id)) throw erro(404, 'Coleção não encontrada.');
  const c = await Colecao.findById(id).lean();
  if (!c) throw erro(404, 'Coleção não encontrada.');
  const ehDono = !!user && String(c.ownerId) === String(user.id);
  const criador = await User.findById(c.ownerId).select('nome avatar').lean();

  const seriesIds = [...new Set(c.items.map(i => String(i.seriesId)))];
  const episodeIds = c.items.filter(i => i.episodeId).map(i => String(i.episodeId));
  const filtro = await getFiltroParental(user);
  const [series, eps] = await Promise.all([
    seriesIds.length
      ? Series.find({ _id: { $in: seriesIds }, isPublished: true, ...filtro }).select('title cover_image content_type isPremium').lean()
      : [],
    episodeIds.length
      ? Episode.find({ _id: { $in: episodeIds }, status: 'published' }).select('seriesId title episode_number isPremium thumbnail').lean()
      : [],
  ]);
  const serieDe = new Map(series.map(s => [String(s._id), s]));
  const epDe = new Map(eps.map(e => [String(e._id), e]));

  const itens = [];
  for (const i of c.items) {
    const s = serieDe.get(String(i.seriesId));
    const e = i.episodeId ? epDe.get(String(i.episodeId)) : null;
    const ok = !!s && (i.tipo === 'obra' || (!!e && String(e.seriesId) === String(i.seriesId)));
    if (!ok) {
      if (ehDono) itens.push({ _id: String(i._id), tipo: i.tipo, indisponivel: true });
      continue;
    }
    itens.push({
      _id: String(i._id),
      tipo: i.tipo,
      seriesId: String(s._id),
      contentType: s.content_type,
      obra: { title: s.title, cover_image: s.cover_image || '' },
      capitulo: i.tipo === 'capitulo' ? { _id: String(e._id), title: e.title, numero: e.episode_number, capa: e.thumbnail || '' } : null,
      pago: s.isPremium === true || (i.tipo === 'capitulo' && e.isPremium === true),
    });
  }
  return {
    _id: String(c._id),
    title: c.title,
    description: c.description || '',
    cover_image: c.cover_image || '',
    criador: { nome: criador?.nome || '', avatar: criador?.avatar || '' },
    ehDono,
    itens,
  };
}

// ─── moderação (admin) ─────────────────────────────────────────────────────

const escaparRegex = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function listarParaAdmin({ q, pagina } = {}) {
  const texto = typeof q === 'string' ? q.trim().slice(0, 100) : '';
  const filtro = texto ? { title: { $regex: escaparRegex(texto), $options: 'i' } } : {};
  const n = Number.parseInt(pagina, 10) >= 1 ? Math.min(Number.parseInt(pagina, 10), 1000) : 1;
  const itens = await Colecao.find(filtro).sort({ createdAt: -1 }).skip((n - 1) * LIMITES.porPaginaAdmin).limit(LIMITES.porPaginaAdmin + 1).lean();
  const donos = await User.find({ _id: { $in: itens.map(i => i.ownerId) } }).select('nome').lean();
  const nomeDe = new Map(donos.map(u => [String(u._id), u.nome]));
  return {
    itens: itens.slice(0, LIMITES.porPaginaAdmin).map(c => ({ ...resumo(c), criador: nomeDe.get(String(c.ownerId)) || '', createdAt: c.createdAt })),
    pagina: n,
    temMais: itens.length > LIMITES.porPaginaAdmin,
  };
}

async function colecaoParaAdmin(id) {
  if (!idValido(id)) throw erro(404, 'Coleção não encontrada.');
  const c = await Colecao.findById(id);
  if (!c) throw erro(404, 'Coleção não encontrada.');
  return c;
}

async function removerCapaComoAdmin(adminId, id) {
  const c = await colecaoParaAdmin(id);
  const antiga = c.cover_image;
  c.cover_image = '';
  await c.save();
  await apagarCapaSeNossa(antiga);
  await AdminLog.create({ adminId, action: 'COLECAO_REMOVER_CAPA', targetId: String(c._id), details: { title: c.title, ownerId: String(c.ownerId) } });
  return resumo(c);
}

async function excluirComoAdmin(adminId, id) {
  const c = await colecaoParaAdmin(id);
  await c.deleteOne();
  await apagarCapaSeNossa(c.cover_image);
  await AdminLog.create({ adminId, action: 'COLECAO_REMOVER', targetId: String(c._id), details: { title: c.title, ownerId: String(c.ownerId) } });
}

/** Para a exclusão da conta (LGPD): as coleções do titular saem com ele, capa inclusa. */
async function apagarDoUsuario(userId) {
  const lista = await Colecao.find({ ownerId: userId }).select('cover_image').lean();
  await Colecao.deleteMany({ ownerId: userId });
  for (const c of lista) await apagarCapaSeNossa(c.cover_image);
}

module.exports = {
  LIMITES, erro, idValido,
  listarMinhas, criar, atualizar, tirarCapa, excluir,
  adicionarItem, reordenar, removerItem, verPublica,
  listarParaAdmin, removerCapaComoAdmin, excluirComoAdmin, apagarDoUsuario,
};
