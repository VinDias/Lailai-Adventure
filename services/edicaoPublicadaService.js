/**
 * Edição pelo autor de OBRA publicada e de capítulo publicado de obra de
 * VÍDEO, com aprovação (Fase 8, item 1). Modelo em models/EdicaoPublicada.js.
 *
 * Fluxo:
 *  1. O autor muda título, sinopse, capa, capas por idioma ou (no capítulo)
 *     legendas por idioma. Nada disso toca a obra ou o capítulo no ar: vai para
 *     a edição pendente, criada na primeira mudança (upsert pelo `_id` do alvo).
 *  2. O autor envia para aprovação. Em análise, nada muda (403).
 *  3. O moderador vê na Fila de Aprovação o antes e o depois e:
 *     - aprova: as mudanças vão ao ar de uma vez, só os campos que o autor
 *       mudou, por cima do que está no ar NA HORA (se o admin mexeu direto
 *       nesse meio tempo, o que ele mexeu e o autor não mudou fica);
 *     - devolve com motivo: a edição volta para o autor e o motivo entra na
 *       conversa do canal, como nas outras devoluções.
 *  Combinado com o cliente em 11/12/2026: até a aprovação, a versão antiga
 *  continua no ar.
 *
 * Arquivos: todo arquivo de uma edição (capa nova, capa ou legenda por
 * idioma) é enviado pelo servidor com nome novo; nunca é uma URL que o
 * navegador mandou. Por isso o que só a edição usa pode ser apagado do Bunny
 * sem consultar o resto do banco: ao trocar de novo, ao desfazer, ao descartar
 * e quando a obra ou o capítulo são excluídos. Na aprovação, a capa e a
 * legenda por idioma que saíram são apagadas (como quando o admin troca);
 * a capa PRINCIPAL antiga fica no Bunny (pode estar em uso em outro lugar:
 * mesma cautela da edição de painéis, services/revisaoEpisodioService.js).
 *
 * Aprovar NÃO avisa capítulo novo nem recalcula recomendação (regra R7 da
 * fase 7): é correção do que já está no ar.
 */
const mongoose = require('mongoose');
const EdicaoPublicada = require('../models/EdicaoPublicada');
const Episode = require('../models/Episode');
const Series = require('../models/Series');
const Channel = require('../models/Channel');
const MensagemPortal = require('../models/MensagemPortal');
const bunnyStorage = require('../utils/bunnyStorage');
const logger = require('../utils/logger');
const { ehObraDeVideo } = require('./videoAutorService');

const IDIOMAS = ['pt', 'en', 'es', 'zh'];
const IDIOMAS_DA_TRADUCAO = ['en', 'es', 'zh'];
const MOTIVO_MAX = 2000;
// A aprovação leva segundos. Trava 'aprovando' mais velha que isto é de uma
// aprovação que caiu no meio: o moderador vê a edição na fila de novo e pode
// aprovar (aplicar de novo dá no mesmo) ou devolver.
const TRAVA_VENCE_MS = 5 * 60 * 1000;

/** Edição que está na fila do moderador: enviada, ou com trava vencida. */
function naFila() {
  return {
    $or: [
      { status: 'enviada' },
      { status: 'aprovando', $or: [{ aprovandoEm: null }, { aprovandoEm: { $lt: new Date(Date.now() - TRAVA_VENCE_MS) } }] },
    ],
  };
}

const MSG_EM_ANALISE = {
  obra: 'A edição desta obra está em análise. Aguarde a aprovação ou a devolução.',
  episodio: 'A edição deste capítulo está em análise. Aguarde a aprovação ou a devolução.',
};

function erro(status, mensagem) {
  const e = new Error(mensagem);
  e.status = status;
  return e;
}

/** Capítulo publicado que usa esta edição: o de obra de vídeo (V-Show, Anicom). */
function episodioUsaEdicao(series) {
  return ehObraDeVideo(series);
}

/** Apaga do Bunny um arquivo do nosso CDN, sem derrubar quem chamou. */
async function apagarSeNosso(url) {
  const caminho = url ? bunnyStorage.caminhoDaUrl(url) : null;
  if (!caminho) return;
  try {
    await bunnyStorage.deleteFromStorage(caminho);
  } catch (e) {
    logger.error(`[EdicaoPublicada] Não consegui apagar ${caminho} do Bunny`, e);
  }
}

// ─── resumo para as telas ──────────────────────────────────────────────────

function mudancasDe(ed) {
  const m = { capas: {}, legendas: {} };
  if (!ed) return m;
  if (typeof ed.title === 'string') m.title = ed.title;
  if (typeof ed.description === 'string') m.description = ed.description;
  if (ed.capa) m.capa = ed.capa;
  for (const l of IDIOMAS) {
    const c = ed.capas && ed.capas[l];
    if (typeof c === 'string') m.capas[l] = c; // '' = remover
    const leg = ed.legendas && ed.legendas[l];
    if (leg && leg.remover) m.legendas[l] = { remover: true };
    else if (leg && leg.url) m.legendas[l] = { url: leg.url, bytes: leg.bytes ?? null };
  }
  return m;
}

function totalDeMudancas(m) {
  return ['title', 'description', 'capa'].filter(k => m[k] !== undefined).length
    + Object.keys(m.capas).length + Object.keys(m.legendas).length;
}

/** O que o Meu Estúdio precisa saber de uma edição. */
function resumo(ed) {
  if (!ed) return null;
  const mudancas = mudancasDe(ed);
  return {
    alvo: ed.alvo,
    id: String(ed._id),
    seriesId: String(ed.seriesId),
    status: ed.status === 'aprovando' ? 'enviada' : ed.status,
    submittedAt: ed.submittedAt ?? null,
    devolucao: ed.devolucao && ed.devolucao.motivo ? { motivo: ed.devolucao.motivo, em: ed.devolucao.em } : null,
    mudancas,
    total: totalDeMudancas(mudancas),
    updatedAt: ed.updatedAt ?? null,
  };
}

/** Arquivos que a edição enviou (capa, capas e legendas por idioma). */
function arquivosDa(ed) {
  const urls = [];
  if (!ed) return urls;
  if (ed.capa) urls.push(ed.capa);
  for (const l of IDIOMAS) {
    if (ed.capas && ed.capas[l]) urls.push(ed.capas[l]);
    if (ed.legendas && ed.legendas[l] && ed.legendas[l].url) urls.push(ed.legendas[l].url);
  }
  return urls;
}

/** Arquivos em uso no alvo no ar (para nunca apagar o que está no ar). */
function arquivosNoAr(doc) {
  const urls = new Set();
  if (!doc) return urls;
  for (const u of [doc.cover_image, doc.thumbnail]) if (u) urls.add(u);
  for (const u of Object.values(doc.coverByLang || {})) if (u) urls.add(u);
  for (const u of Object.values(doc.thumbnailByLang || {})) if (u) urls.add(u);
  for (const s of doc.subtitles || []) if (s && s.url) urls.add(s.url);
  return urls;
}

async function alvoNoAr(ed) {
  const Model = ed.alvo === 'obra' ? Series : Episode;
  return Model.findById(ed._id).select('cover_image coverByLang thumbnail thumbnailByLang subtitles').lean();
}

/** Apaga um arquivo que a edição deixou de usar, se ele não estiver no ar. */
async function apagarSeForaDoAr(ref, url) {
  if (!url) return;
  if (arquivosNoAr(await alvoNoAr(ref)).has(url)) return;
  await apagarSeNosso(url);
}

/** Edição enviada ou sendo aprovada: o autor não mexe. */
async function emAnalise(id) {
  return !!(await EdicaoPublicada.exists({ _id: id, status: { $in: ['enviada', 'aprovando'] } }));
}

/** Apaga do Bunny o que só as edições usavam (nada que esteja no ar). */
async function apagarArquivosSoDasEdicoes(edicoes) {
  let apagados = 0;
  for (const ed of edicoes) {
    const noAr = arquivosNoAr(await alvoNoAr(ed));
    for (const u of arquivosDa(ed)) {
      if (noAr.has(u)) continue;
      await apagarSeNosso(u);
      apagados += 1;
    }
  }
  return apagados;
}

// ─── abrir e gravar ────────────────────────────────────────────────────────

/**
 * A edição em que o autor está mexendo; nasce agora se não há. Upsert pelo
 * `_id` do alvo: duas ações ao mesmo tempo criam UMA edição.
 */
async function abrir({ alvo, doc, seriesId, user }) {
  let ed;
  try {
    ed = await EdicaoPublicada.findOneAndUpdate(
      { _id: doc._id },
      { $setOnInsert: { alvo, seriesId, userId: user.id, status: 'editando' } },
      { upsert: true, new: true }
    ).lean();
  } catch (e) {
    if (e && e.code === 11000) ed = await EdicaoPublicada.findById(doc._id).lean();
    else throw e;
  }
  if (!ed) throw erro(409, 'Não foi possível abrir a edição. Tente de novo.');
  if (ed.status !== 'editando') throw erro(403, MSG_EM_ANALISE[alvo]);
  return ed;
}

/**
 * Aplica `update` na edição EM ANDAMENTO e devolve como ela era antes (para
 * quem chamou apagar o arquivo que saiu). Enviada no meio do caminho: 403.
 */
async function gravar(alvo, id, update, filtroExtra = {}) {
  const anterior = await EdicaoPublicada.findOneAndUpdate(
    { _id: id, status: 'editando', ...filtroExtra },
    update,
    { new: false }
  ).lean();
  if (anterior) return anterior;
  const existe = await EdicaoPublicada.findById(id).select('status').lean();
  if (existe && existe.status !== 'editando') throw erro(403, MSG_EM_ANALISE[alvo]);
  throw erro(409, 'A edição mudou enquanto você salvava. Atualize a tela e tente de novo.');
}

async function lerResumo(id) {
  return resumo(await EdicaoPublicada.findById(id).lean());
}

// ─── texto: título e sinopse ───────────────────────────────────────────────

/**
 * `campos`: { title?, description? } (só o que veio). Igual ao que está no ar
 * desfaz a mudança daquele campo. A sinopse nova é traduzida agora (en, es,
 * zh) e a tradução entra junto na aprovação.
 */
async function salvarTexto({ alvo, doc, series, user, campos }) {
  // Antes da tradução (que pode levar minutos): em análise não se muda nada.
  if (await emAnalise(doc._id)) throw erro(403, MSG_EM_ANALISE[alvo]);
  const set = {};
  const unset = {};
  if (campos.title !== undefined) {
    if (typeof campos.title !== 'string' || !campos.title.trim()) throw erro(400, 'O título não pode ficar vazio.');
    const titulo = campos.title.trim();
    if (titulo === String(doc.title ?? '').trim()) unset.title = 1;
    else set.title = titulo;
  }
  if (campos.description !== undefined) {
    if (campos.description !== null && typeof campos.description !== 'string') throw erro(400, 'Sinopse inválida.');
    const sinopse = String(campos.description ?? '').trim();
    if (sinopse === String(doc.description ?? '').trim()) {
      unset.description = 1;
      unset.traducoes = 1;
    } else {
      set.description = sinopse;
      const traducoes = sinopse
        ? await require('./translationService').buildTranslationsSafe(
          { description: sinopse }, `edição de ${alvo} ${doc._id} (portal)`)
        : null;
      if (traducoes) {
        for (const l of IDIOMAS_DA_TRADUCAO) {
          if (traducoes[l] && traducoes[l].description) set[`traducoes.${l}`] = traducoes[l].description;
          else unset[`traducoes.${l}`] = 1;
        }
      } else {
        unset.traducoes = 1;
      }
    }
  }
  if (Object.keys(set).length === 0 && Object.keys(unset).length === 0) {
    throw erro(400, 'Nada para salvar: envie o título ou a sinopse.');
  }
  await abrir({ alvo, doc, seriesId: series._id, user });
  const update = {};
  if (Object.keys(set).length) update.$set = set;
  if (Object.keys(unset).length) update.$unset = unset;
  await gravar(alvo, doc._id, update);
  return lerResumo(doc._id);
}

// ─── capa principal ────────────────────────────────────────────────────────

/** Capa nova da obra (`cover_image`) ou do capítulo (`thumbnail`), na edição. */
async function salvarCapaPrincipal({ alvo, doc, series, user, buffer }) {
  const midia = require('./midiaPorIdiomaService');
  // Confere antes de abrir a edição: em análise, nada sobe para o Bunny.
  const existente = await EdicaoPublicada.findById(doc._id).select('status').lean();
  if (existente && existente.status !== 'editando') throw erro(403, MSG_EM_ANALISE[alvo]);
  const tipo = await midia.conferirCapa(buffer);
  midia.exigirBunny();
  const ext = tipo === 'png' ? 'png' : 'jpg';
  const caminho = alvo === 'obra'
    ? `${midia.pastaDaObra(series)}/capas/capa-${midia.sufixoUnico()}.${ext}`
    : `${require('./envioEpisodioService').pastaDoEpisodio(series, doc, new mongoose.Types.ObjectId())}/capa.${ext}`;
  const url = await midia.subir(buffer, caminho, tipo === 'png' ? 'image/png' : 'image/jpeg');
  let anterior;
  try {
    await abrir({ alvo, doc, seriesId: series._id, user });
    anterior = await gravar(alvo, doc._id, { $set: { capa: url } });
  } catch (e) {
    await apagarSeNosso(url);
    throw e;
  }
  if (anterior.capa && anterior.capa !== url) await apagarSeForaDoAr({ alvo, _id: doc._id }, anterior.capa);
  return lerResumo(doc._id);
}

/** Desfaz a capa nova (a do ar continua). */
async function desfazerCapaPrincipal({ alvo, doc }) {
  const ed = await EdicaoPublicada.findById(doc._id).lean();
  if (!ed || !ed.capa) {
    if (ed && ed.status !== 'editando') throw erro(403, MSG_EM_ANALISE[alvo]);
    throw erro(404, 'Não há capa nova nesta edição.');
  }
  const anterior = await gravar(alvo, doc._id, { $unset: { capa: 1 } }, { capa: ed.capa });
  await apagarSeForaDoAr({ alvo, _id: doc._id }, anterior.capa);
  return lerResumo(doc._id);
}

// ─── por idioma (chamado por services/midiaPorIdiomaService.js) ────────────

/**
 * Capa ou legenda de UM idioma já enviada ao Bunny (`valor`: URL da capa ou
 * { url, bytes } da legenda): grava na edição; o arquivo que ela substituiu
 * NA EDIÇÃO sai do Bunny. Falhou: quem chamou apaga o que subiu.
 */
async function gravarPorIdioma({ alvo, doc, series, user, tipo, idioma, valor }) {
  await abrir({ alvo, doc, seriesId: series._id, user });
  const campo = tipo === 'legenda' ? `legendas.${idioma}` : `capas.${idioma}`;
  const anterior = await gravar(alvo, doc._id, { $set: { [campo]: valor } });
  const antes = tipo === 'legenda'
    ? anterior.legendas && anterior.legendas[idioma] && anterior.legendas[idioma].url
    : anterior.capas && anterior.capas[idioma];
  const nova = tipo === 'legenda' ? valor.url : valor;
  if (antes && antes !== nova) await apagarSeForaDoAr({ alvo, _id: doc._id }, antes);
  return { edicao: await lerResumo(doc._id) };
}

/**
 * Remover de UM idioma numa obra/capítulo no ar. Se já há mudança pendente
 * nesse idioma (arquivo novo ou remoção), DESFAZ a mudança; senão, marca a
 * remoção do que está no ar. Nada no ar e nada pendente: 404.
 */
async function removerPorIdioma({ alvo, doc, series, user, tipo, idioma, temNoAr }) {
  const campo = tipo === 'legenda' ? `legendas.${idioma}` : `capas.${idioma}`;
  const ed = await EdicaoPublicada.findById(doc._id).lean();
  if (ed && ed.status !== 'editando') throw erro(403, MSG_EM_ANALISE[alvo]);
  const pendente = tipo === 'legenda' ? ed && ed.legendas && ed.legendas[idioma] : ed && ed.capas && ed.capas[idioma];
  const temPendente = tipo === 'legenda' ? !!(pendente && (pendente.url || pendente.remover)) : typeof pendente === 'string';

  if (temPendente) {
    const filtro = tipo === 'legenda'
      ? (pendente.url ? { [`${campo}.url`]: pendente.url } : { [`${campo}.remover`]: true })
      : { [campo]: pendente };
    const anterior = await gravar(alvo, doc._id, { $unset: { [campo]: 1 } }, filtro);
    const arquivo = tipo === 'legenda'
      ? anterior.legendas && anterior.legendas[idioma] && anterior.legendas[idioma].url
      : anterior.capas && anterior.capas[idioma];
    if (arquivo) await apagarSeForaDoAr({ alvo, _id: doc._id }, arquivo);
    return { desfeito: true, edicao: await lerResumo(doc._id) };
  }
  if (!temNoAr) throw erro(404, tipo === 'legenda' ? 'Não há legenda neste idioma.' : 'Não há capa neste idioma.');
  await abrir({ alvo, doc, seriesId: series._id, user });
  await gravar(alvo, doc._id, { $set: { [campo]: tipo === 'legenda' ? { remover: true } : '' } });
  return { desfeito: false, edicao: await lerResumo(doc._id) };
}

// ─── enviar, descartar, listar ─────────────────────────────────────────────

/** O autor envia a edição para aprovação. O alvo precisa continuar no ar. */
async function enviar({ alvo, doc }) {
  const ed = await EdicaoPublicada.findById(doc._id).lean();
  if (!ed) throw erro(400, 'Não há mudança para enviar. Faça a mudança primeiro.');
  if (ed.status !== 'editando') throw erro(400, 'A edição já foi enviada para aprovação. Aguarde a revisão do editor.');
  if (totalDeMudancas(mudancasDe(ed)) === 0) throw erro(400, 'Não há mudança para enviar. Faça a mudança primeiro.');
  const enviada = await EdicaoPublicada.findOneAndUpdate(
    { _id: doc._id, status: 'editando', updatedAt: ed.updatedAt },
    { $set: { status: 'enviada', submittedAt: new Date() } },
    { new: true }
  ).lean();
  if (!enviada) throw erro(409, 'A edição mudou durante o envio. Atualize a tela e tente de novo.');
  return resumo(enviada);
}

/** O autor desiste: a edição some e os arquivos que só ela usava saem do Bunny. */
async function descartar({ alvo, doc }) {
  const ed = await EdicaoPublicada.findOneAndDelete({ _id: doc._id, status: 'editando' }).lean();
  if (!ed) {
    const existe = await EdicaoPublicada.exists({ _id: doc._id });
    if (existe) throw erro(403, MSG_EM_ANALISE[alvo]);
    return { descartada: false, apagadosDoBunny: 0 };
  }
  return { descartada: true, apagadosDoBunny: await apagarArquivosSoDasEdicoes([ed]) };
}

/** As edições da obra e dos capítulos dela (para o Meu Estúdio). */
async function listarDaObra(seriesId) {
  const eds = await EdicaoPublicada.find({ seriesId }).lean();
  return eds.map(resumo);
}

/**
 * A obra ou o capítulo foi (ou vai ser) excluído: a edição não tem para onde
 * ir. Sai junto, com os arquivos que só ela usava. Nunca derruba quem chamou.
 */
async function removerPorFiltro(filtro) {
  const eds = await EdicaoPublicada.find(filtro).lean();
  if (eds.length === 0) return { removidas: 0, apagadosDoBunny: 0 };
  await EdicaoPublicada.deleteMany({ _id: { $in: eds.map(e => e._id) } });
  return { removidas: eds.length, apagadosDoBunny: await apagarArquivosSoDasEdicoes(eds) };
}

// ─── aprovar e devolver ────────────────────────────────────────────────────

/** $set/$unset da sinopse e da tradução dela, por caminho (o gênero traduzido fica). */
function camposDaSinopse(ed, atual, set, unset) {
  if (typeof ed.description !== 'string') return;
  set.description = ed.description;
  for (const l of IDIOMAS_DA_TRADUCAO) {
    const nova = ed.traducoes && ed.traducoes[l];
    const doIdioma = atual.translations ? atual.translations[l] : undefined;
    if (nova) {
      if (doIdioma === null) set[`translations.${l}`] = { description: nova };
      else set[`translations.${l}.description`] = nova;
    } else if (doIdioma) {
      unset[`translations.${l}.description`] = 1;
    }
  }
}

/** Lista de legendas depois da edição, na ordem que estava (as novas no fim). */
function legendasDepois(noAr, legendas) {
  const porIdioma = new Map();
  for (const s of noAr) if (!porIdioma.has(s.language)) porIdioma.set(s.language, s);
  for (const l of IDIOMAS) {
    const m = legendas && legendas[l];
    if (!m) continue;
    if (m.remover) porIdioma.delete(l);
    else if (m.url) porIdioma.set(l, { language: l, url: m.url, bytes: m.bytes });
  }
  const lista = [];
  const postos = new Set();
  for (const s of noAr) {
    if (postos.has(s.language) || !porIdioma.has(s.language)) continue;
    lista.push(porIdioma.get(s.language));
    postos.add(s.language);
  }
  for (const l of IDIOMAS) if (porIdioma.has(l) && !postos.has(l)) lista.push(porIdioma.get(l));
  return lista;
}

/** Filtro que só casa se as legendas no ar são exatamente as lidas. */
function travaDasLegendas(noAr) {
  if (noAr.length === 0) return { $or: [{ subtitles: { $exists: false } }, { subtitles: { $size: 0 } }] };
  return { subtitles: { $size: noAr.length, $all: noAr.map(s => ({ $elemMatch: { language: s.language, url: s.url } })) } };
}

function temLegendas(ed) {
  return IDIOMAS.some(l => ed.legendas && ed.legendas[l] && (ed.legendas[l].url || ed.legendas[l].remover));
}

async function aplicarNaObra(ed) {
  const atual = await Series.findById(ed._id).select('isPublished translations').lean();
  if (!atual) throw erro(404, 'Obra não encontrada.');
  if (!atual.isPublished) throw erro(409, 'A obra não está mais publicada. Nada foi trocado.');
  const set = {};
  const unset = {};
  if (typeof ed.title === 'string') set.title = ed.title;
  camposDaSinopse(ed, atual, set, unset);
  if (ed.capa) set.cover_image = ed.capa;
  for (const l of IDIOMAS) if (ed.capas && typeof ed.capas[l] === 'string') set[`coverByLang.${l}`] = ed.capas[l];
  const update = { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) };
  const antigo = await Series.findOneAndUpdate({ _id: ed._id, isPublished: true }, update, { new: false }).lean();
  if (!antigo) throw erro(409, 'A obra mudou durante a aprovação. Nada foi trocado.');
  const sairam = [];
  for (const l of IDIOMAS) {
    if (!ed.capas || typeof ed.capas[l] !== 'string') continue;
    const velha = antigo.coverByLang && antigo.coverByLang[l];
    if (velha && velha !== ed.capas[l]) sairam.push(velha);
  }
  return { antigo, sairam };
}

async function aplicarNoEpisodio(ed) {
  let atual = await Episode.findById(ed._id).select('status translations subtitles').lean();
  const set = {};
  const unset = {};
  let antigo = null;
  for (let tentativa = 0; tentativa < 3 && !antigo; tentativa++) {
    if (!atual) throw erro(404, 'Capítulo não encontrado.');
    if (atual.status !== 'published') throw erro(409, 'O capítulo não está mais publicado. Nada foi trocado.');
    for (const k of Object.keys(set)) delete set[k];
    for (const k of Object.keys(unset)) delete unset[k];
    if (typeof ed.title === 'string') set.title = ed.title;
    camposDaSinopse(ed, atual, set, unset);
    if (ed.capa) set.thumbnail = ed.capa;
    for (const l of IDIOMAS) if (ed.capas && typeof ed.capas[l] === 'string') set[`thumbnailByLang.${l}`] = ed.capas[l];
    const filtro = { _id: ed._id, status: 'published' };
    if (temLegendas(ed)) {
      const noAr = atual.subtitles || [];
      set.subtitles = legendasDepois(noAr, ed.legendas);
      Object.assign(filtro, travaDasLegendas(noAr));
    }
    const update = { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) };
    antigo = await Episode.findOneAndUpdate(filtro, update, { new: false }).lean();
    if (!antigo) atual = await Episode.findById(ed._id).select('status translations subtitles').lean();
  }
  if (!antigo) throw erro(409, 'O capítulo mudou durante a aprovação. Nada foi trocado. Tente de novo.');
  const sairam = [];
  for (const l of IDIOMAS) {
    if (!ed.capas || typeof ed.capas[l] !== 'string') continue;
    const velha = antigo.thumbnailByLang && antigo.thumbnailByLang[l];
    if (velha && velha !== ed.capas[l]) sairam.push(velha);
  }
  if (temLegendas(ed)) {
    const ficaram = new Set((set.subtitles || []).map(s => s.url));
    for (const s of antigo.subtitles || []) if (s.url && !ficaram.has(s.url)) sairam.push(s.url);
  }
  return { antigo, sairam };
}

/**
 * Moderador aprova: as mudanças vão ao ar num único update; só depois a
 * edição é apagada e os arquivos por idioma que saíram, também.
 */
async function aprovar(id) {
  const ed = await EdicaoPublicada.findOneAndUpdate(
    { _id: id, ...naFila() },
    { $set: { status: 'aprovando', aprovandoEm: new Date() } },
    { new: true }
  ).lean();
  if (!ed) {
    const existe = await EdicaoPublicada.exists({ _id: id });
    throw existe
      ? erro(400, 'Esta edição não está aguardando aprovação (nada a aprovar).')
      : erro(404, 'Edição não encontrada.');
  }
  let feito;
  try {
    feito = ed.alvo === 'obra' ? await aplicarNaObra(ed) : await aplicarNoEpisodio(ed);
  } catch (e) {
    await EdicaoPublicada.updateOne({ _id: id, status: 'aprovando' }, { $set: { status: 'enviada' }, $unset: { aprovandoEm: 1 } })
      .catch(err => logger.error(`[EdicaoPublicada] Trava da edição ${id} não desfeita (vence sozinha)`, err));
    throw e;
  }
  // Daqui em diante a edição JÁ está no ar: nada do que falhar abaixo a
  // devolve para a fila (se o apagar falhar, a trava vence sozinha e aprovar
  // de novo dá no mesmo).
  try {
    await EdicaoPublicada.deleteOne({ _id: id, status: 'aprovando' });
  } catch (e) {
    logger.error(`[EdicaoPublicada] Edição ${id} foi ao ar mas não saiu do banco`, e);
  }
  for (const u of feito.sairam) await apagarSeNosso(u);
  // R7: NÃO chama notifyEpisodePublished nem dispararRecalculo.
  const Model = ed.alvo === 'obra' ? Series : Episode;
  const doc = await Model.findById(ed._id).lean().catch(() => null);
  return {
    alvo: ed.alvo,
    id: String(ed._id),
    seriesId: String(doc && doc.seriesId && ed.alvo === 'episodio' ? doc.seriesId : ed.seriesId),
    mudancas: mudancasDe(ed),
    doc,
    apagadosDoBunny: feito.sairam.length,
  };
}

/**
 * Moderador devolve: a edição volta para o autor com o motivo; nada muda no
 * ar. O motivo entra na conversa do canal (refTipo da obra ou do capítulo).
 */
async function devolver(id, texto, adminId) {
  const motivo = typeof texto === 'string' ? texto.trim() : '';
  if (!motivo) throw erro(400, 'texto é obrigatório.');
  if (motivo.length > MOTIVO_MAX) throw erro(400, `O motivo passa de ${MOTIVO_MAX} caracteres.`);
  const ed = await EdicaoPublicada.findOneAndUpdate(
    { _id: id, ...naFila() },
    { $set: { status: 'editando', submittedAt: null, devolucao: { motivo, em: new Date() } }, $unset: { aprovandoEm: 1 } },
    { new: true }
  ).lean();
  if (!ed) {
    const existe = await EdicaoPublicada.exists({ _id: id });
    throw existe
      ? erro(400, 'Este item não está aguardando aprovação (nada a devolver).')
      : erro(404, 'Edição não encontrada.');
  }
  // O canal é o da obra em que o capítulo está AGORA (o admin pode ter movido).
  const ep = ed.alvo === 'episodio' ? await Episode.findById(ed._id).select('seriesId').lean() : null;
  const serie = await Series.findById((ep && ep.seriesId) || ed.seriesId).select('channelId').lean();
  const canal = serie && serie.channelId ? await Channel.findById(serie.channelId).lean() : null;
  let mensagem = null;
  if (canal) {
    mensagem = await MensagemPortal.create({
      canalId: canal._id,
      ownerUserId: canal.ownerId,
      autorTipo: 'editor',
      autorUserId: adminId,
      texto: motivo,
      refTipo: ed.alvo === 'obra' ? 'series' : 'episode',
      refId: ed._id,
    });
  }
  return { edicao: resumo(ed), mensagem, canalId: canal ? String(canal._id) : null };
}

// ─── fila do moderador ─────────────────────────────────────────────────────

/** Cards das edições enviadas, com o antes (no ar) e o depois (a edição). */
async function itensDaFila() {
  const eds = await EdicaoPublicada.find(naFila()).lean();
  if (eds.length === 0) return [];
  const idsObra = eds.filter(e => e.alvo === 'obra').map(e => e._id);
  const idsEp = eds.filter(e => e.alvo === 'episodio').map(e => e._id);
  const [obrasAlvo, episodios] = await Promise.all([
    idsObra.length ? Series.find({ _id: { $in: idsObra } }).select('title description cover_image coverByLang isPublished').lean() : [],
    idsEp.length ? Episode.find({ _id: { $in: idsEp } }).select('title description thumbnail thumbnailByLang subtitles episode_number status seriesId').lean() : [],
  ]);
  // A obra de um capítulo é a de AGORA (o admin pode ter movido o capítulo).
  const obraDe = new Map(eds.map(e => [String(e._id), String(e.seriesId)]));
  for (const ep of episodios) if (ep.seriesId) obraDe.set(String(ep._id), String(ep.seriesId));
  const series = await Series.find({ _id: { $in: [...new Set(obraDe.values())] } })
    .select('title isPublished channelId content_type').lean();
  const canais = await Channel.find({ _id: { $in: series.map(s => s.channelId).filter(Boolean) } }).select('name').lean();
  const noArPorId = new Map([...obrasAlvo, ...episodios].map(d => [String(d._id), d]));
  const seriePorId = new Map(series.map(s => [String(s._id), s]));
  const canalPorId = new Map(canais.map(c => [String(c._id), c]));

  const itens = [];
  for (const ed of eds) {
    const noAr = noArPorId.get(String(ed._id));
    const serie = seriePorId.get(obraDe.get(String(ed._id)));
    if (!noAr || !serie) continue; // alvo excluído depois do envio
    const m = mudancasDe(ed);
    const mudancas = [];
    if (m.title !== undefined) mudancas.push({ campo: 'title', antes: noAr.title ?? '', depois: m.title });
    if (m.description !== undefined) mudancas.push({ campo: 'description', antes: noAr.description ?? '', depois: m.description });
    if (m.capa !== undefined) mudancas.push({ campo: 'capa', antes: (ed.alvo === 'obra' ? noAr.cover_image : noAr.thumbnail) || null, depois: m.capa });
    const capasNoAr = (ed.alvo === 'obra' ? noAr.coverByLang : noAr.thumbnailByLang) || {};
    for (const l of IDIOMAS) {
      if (m.capas[l] !== undefined) mudancas.push({ campo: 'capaIdioma', idioma: l, antes: capasNoAr[l] || null, depois: m.capas[l] || null });
    }
    for (const l of IDIOMAS) {
      if (!m.legendas[l]) continue;
      const atual = (noAr.subtitles || []).find(s => s.language === l);
      mudancas.push({ campo: 'legenda', idioma: l, antes: atual ? atual.url : null, depois: m.legendas[l].remover ? null : m.legendas[l].url });
    }
    const canal = serie.channelId ? canalPorId.get(String(serie.channelId)) : null;
    itens.push({
      tipo: 'edicao',
      id: ed._id,
      alvo: ed.alvo,
      title: noAr.title,
      thumbnail: (ed.alvo === 'obra' ? noAr.cover_image : noAr.thumbnail) || null,
      episode_number: ed.alvo === 'episodio' ? noAr.episode_number ?? null : undefined,
      content_type: serie.content_type ?? 'hiqua',
      serie: { id: serie._id, title: serie.title, isPublished: !!serie.isPublished },
      canal: serie.channelId ? { id: serie.channelId, name: canal ? canal.name : null } : null,
      submittedAt: ed.submittedAt,
      mudancas,
    });
  }
  return itens;
}

/** Edições na fila (enviadas ou aprovando) das obras dadas: pendentes do Meu Estúdio. */
function contarNaFila(seriesIds) {
  return EdicaoPublicada.countDocuments({ seriesId: { $in: seriesIds }, status: { $in: ['enviada', 'aprovando'] } });
}

module.exports = {
  IDIOMAS, MSG_EM_ANALISE, TRAVA_VENCE_MS,
  episodioUsaEdicao, emAnalise,
  resumo, listarDaObra, contarNaFila,
  salvarTexto, salvarCapaPrincipal, desfazerCapaPrincipal,
  gravarPorIdioma, removerPorIdioma,
  enviar, descartar, removerPorFiltro,
  aprovar, devolver, itensDaFila,
  // para os testes
  legendasDepois, travaDasLegendas,
};
