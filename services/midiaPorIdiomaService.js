/**
 * Legendas e capas por idioma (Fase 7, frente B, itens 1 e 2).
 *
 * - LEGENDA: um arquivo por idioma em cada episódio (`Episode.subtitles`).
 *   O autor envia .srt ou .vtt; o servidor guarda sempre WebVTT, o formato que
 *   o navegador entende no <track>.
 * - CAPA: uma por idioma na obra (`Series.coverByLang`) e no episódio
 *   (`Episode.thumbnailByLang`). Sem a do idioma, vale a original; quem
 *   decide isso é o cliente (utils/capaPorIdioma.ts).
 *
 * Regras:
 * - Quem mexe: admin em qualquer um; o dono do canal só em rascunho NÃO
 *   enviado (mesma guarda do envio da pasta). Episódio ou obra no ar: o
 *   autor não troca (403), pede ao moderador. Quem não é dono recebe 404.
 *   A guarda vai DENTRO do update, para um "Enviar para aprovação" feito no
 *   meio do caminho não ser atropelado.
 * - Um update por idioma, nunca a lista inteira: duas legendas enviadas ao
 *   mesmo tempo não se perdem.
 * - Nome novo a cada envio (o CDN nunca serve o arquivo antigo) e o arquivo
 *   que sai é apagado do Bunny depois da gravação.
 * - O servidor confere o arquivo pelo CONTEÚDO (legenda: texto com horários;
 *   capa: JPEG ou PNG).
 */
const mongoose = require('mongoose');
const Episode = require('../models/Episode');
const Series = require('../models/Series');
const Channel = require('../models/Channel');
const bunnyStorage = require('../utils/bunnyStorage');
const logger = require('../utils/logger');
const { isAdminUser } = require('../utils/ownership');
const { toSlug } = require('../utils/slug');
const envio = require('./envioEpisodioService');

const IDIOMAS = ['pt', 'en', 'es', 'zh'];
const LEGENDA_MAX_BYTES = 1024 * 1024; // 1 MB: um filme inteiro cabe em ~200 KB
const CAPA_MAX_BYTES = 5 * 1024 * 1024;

function erro(status, mensagem) {
  const e = new Error(mensagem);
  e.status = status;
  return e;
}

function idioma(valor) {
  if (!IDIOMAS.includes(valor)) throw erro(400, `Idioma inválido. Use um destes: ${IDIOMAS.join(', ')}.`);
  return valor;
}

// ─── legenda: SRT/VTT -> WebVTT ────────────────────────────────────────────

const HORARIO = /(\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3}\s*-->\s*(\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3}/;

/**
 * Texto do arquivo de legenda -> WebVTT. Aceita .vtt (cabeçalho WEBVTT) e
 * .srt (sem cabeçalho, horários com vírgula). Recusa o que não tem nenhuma
 * linha de horário: foi o arquivo errado.
 */
function paraWebVtt(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw erro(400, 'Envie o arquivo da legenda (.srt ou .vtt).');
  if (buffer.length > LEGENDA_MAX_BYTES) throw erro(413, 'Legenda grande demais (máximo de 1 MB).');
  if (buffer.includes(0)) throw erro(400, 'Este arquivo não é uma legenda de texto (.srt ou .vtt).');
  let texto = buffer.toString('utf8');
  if (texto.includes('�')) throw erro(400, 'A legenda precisa estar salva em UTF-8.');
  texto = texto.replace(/^﻿/, '').replace(/\r\n?/g, '\n');

  if (!texto.split('\n').some(l => HORARIO.test(l))) {
    throw erro(400, 'Não encontrei horários na legenda. Envie um arquivo .srt ou .vtt.');
  }
  if (/^WEBVTT(\s|$)/.test(texto)) return texto.endsWith('\n') ? texto : `${texto}\n`;

  // SRT: troca a vírgula dos milésimos por ponto, só nas linhas de horário.
  const linhas = texto.split('\n').map(l => (HORARIO.test(l) ? l.replace(/(\d),(\d)/g, '$1.$2') : l));
  return `WEBVTT\n\n${linhas.join('\n').trim()}\n`;
}

// ─── quem pode mexer ───────────────────────────────────────────────────────

async function ehDonoDaObra(user, series) {
  if (!series.channelId || !user?.id) return false;
  const canal = await Channel.findOne({ _id: series.channelId, ownerId: user.id, isActive: true }).select('_id').lean();
  return !!canal;
}

async function acharEpisodio(episodeId) {
  try {
    return await Episode.findById(episodeId).lean();
  } catch (e) {
    if (e.name === 'CastError') return null;
    throw e;
  }
}

async function acharObra(seriesId) {
  try {
    return await Series.findById(seriesId).select('title channelId isPublished submittedAt').lean();
  } catch (e) {
    if (e.name === 'CastError') return null;
    throw e;
  }
}

/** Episódio + obra + guarda do update. 404 para quem não é dono nem admin. */
async function alvoDoEpisodio(user, episodeId) {
  const episode = await acharEpisodio(episodeId);
  const series = episode ? await acharObra(episode.seriesId) : null;
  if (!episode || !series) throw erro(404, 'Episódio não encontrado.');
  if (isAdminUser(user)) return { episode, series, guarda: {} };
  if (!(await ehDonoDaObra(user, series))) throw erro(404, 'Episódio não encontrado.');
  if (episode.status !== 'draft' || episode.submittedAt) {
    throw erro(403, 'Episódio no ar ou em análise: peça ao moderador para trocar a legenda ou a capa.');
  }
  return { episode, series, guarda: { status: 'draft', submittedAt: null } };
}

async function alvoDaObra(user, seriesId) {
  const series = await acharObra(seriesId);
  if (!series) throw erro(404, 'Obra não encontrada.');
  if (isAdminUser(user)) return { series, guarda: {} };
  if (!(await ehDonoDaObra(user, series))) throw erro(404, 'Obra não encontrada.');
  if (series.isPublished || series.submittedAt) {
    throw erro(403, 'Obra no ar ou em análise: peça ao moderador para trocar a capa.');
  }
  return { series, guarda: { isPublished: false, submittedAt: null } };
}

function exigirBunny() {
  if (!bunnyStorage.isConfigured() && !bunnyStorage.hasTestUploader()) {
    throw erro(500, 'BUNNY_STORAGE_ZONE e BUNNY_STORAGE_KEY não configurados no .env.');
  }
}

async function subir(buffer, caminho, contentType) {
  try {
    return await bunnyStorage.uploadBufferToStorage(buffer, caminho, contentType);
  } catch (e) {
    logger.error(`[MidiaPorIdioma] Falha ao subir ${caminho}`, e);
    throw erro(502, 'O arquivo não chegou ao Bunny. Tente de novo.');
  }
}

/** Apaga do Bunny o arquivo que saiu (só do nosso CDN), sem derrubar o pedido. */
async function apagarSeNosso(url) {
  const caminho = url ? bunnyStorage.caminhoDaUrl(url) : null;
  if (!caminho) return;
  try {
    await bunnyStorage.deleteFromStorage(caminho);
  } catch (e) {
    logger.error(`[MidiaPorIdioma] Não consegui apagar ${caminho} do Bunny`, e);
  }
}

function pastaDaObra(series) {
  return `lorflux/series/${toSlug(series.title) || String(series._id)}`;
}

function sufixoUnico() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}-${new mongoose.Types.ObjectId().toString().slice(-6)}`;
}

async function conferirCapa(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw erro(400, 'Envie o arquivo da capa.');
  if (buffer.length > CAPA_MAX_BYTES) throw erro(413, 'Capa grande demais (máximo de 5 MB).');
  const { tipoPeloConteudo, tamanhoPeloCabecalho } = await envio.carregarRegras();
  const tipo = tipoPeloConteudo(buffer);
  if (tipo !== 'jpeg' && tipo !== 'png') throw erro(400, 'A capa tem de ser JPEG ou PNG.');
  if (!tamanhoPeloCabecalho(buffer)) throw erro(400, 'Não foi possível ler o tamanho da imagem.');
  return tipo;
}

// ─── legendas ──────────────────────────────────────────────────────────────

/** Grava (ou troca) a legenda de UM idioma. */
async function salvarLegenda({ user, episodeId, idioma: lang, buffer }) {
  idioma(lang);
  const alvo = await alvoDoEpisodio(user, episodeId);
  const vtt = Buffer.from(paraWebVtt(buffer), 'utf8');
  exigirBunny();

  const caminho = `${envio.pastaDoEpisodio(alvo.series, alvo.episode, new mongoose.Types.ObjectId())}/legenda-${lang}.vtt`;
  const url = await subir(vtt, caminho, 'text/vtt; charset=utf-8');
  const nova = { language: lang, url, bytes: vtt.length };

  // Troca no lugar; se ainda não há legenda deste idioma, acrescenta. O push
  // só casa se NENHUMA legenda do idioma existe: dois envios ao mesmo tempo
  // não deixam o idioma duplicado (o perdedor tenta a troca de novo).
  let antiga = null;
  let gravou = false;
  for (let tentativa = 0; tentativa < 3 && !gravou; tentativa++) {
    const anterior = await Episode.findOneAndUpdate(
      { _id: alvo.episode._id, ...alvo.guarda, 'subtitles.language': lang },
      { $set: { 'subtitles.$.url': url, 'subtitles.$.bytes': nova.bytes } },
      { new: false }
    ).select('subtitles').lean();
    if (anterior) {
      antiga = (anterior.subtitles || []).find(s => s.language === lang)?.url || null;
      gravou = true;
      break;
    }
    const r = await Episode.updateOne(
      { _id: alvo.episode._id, ...alvo.guarda, 'subtitles.language': { $ne: lang } },
      { $push: { subtitles: nova } }
    );
    if (r.modifiedCount === 1) gravou = true;
  }
  if (!gravou) {
    await apagarSeNosso(url);
    throw erro(409, 'O episódio mudou durante o envio (foi enviado para aprovação ou apagado). Nada foi alterado.');
  }
  await apagarSeNosso(antiga);
  const doc = await Episode.findById(alvo.episode._id).select('subtitles').lean();
  return { subtitles: doc.subtitles || [] };
}

async function removerLegenda({ user, episodeId, idioma: lang }) {
  idioma(lang);
  const alvo = await alvoDoEpisodio(user, episodeId);
  const anterior = await Episode.findOneAndUpdate(
    { _id: alvo.episode._id, ...alvo.guarda, 'subtitles.language': lang },
    { $pull: { subtitles: { language: lang } } },
    { new: false }
  ).select('subtitles').lean();
  if (!anterior) throw erro(404, 'Não há legenda neste idioma.');
  await apagarSeNosso((anterior.subtitles || []).find(s => s.language === lang)?.url);
  const doc = await Episode.findById(alvo.episode._id).select('subtitles').lean();
  return { subtitles: doc.subtitles || [] };
}

// ─── capas ─────────────────────────────────────────────────────────────────

async function salvarCapaDoEpisodio({ user, episodeId, idioma: lang, buffer }) {
  idioma(lang);
  const alvo = await alvoDoEpisodio(user, episodeId);
  const tipo = await conferirCapa(buffer);
  exigirBunny();
  const caminho = `${envio.pastaDoEpisodio(alvo.series, alvo.episode, new mongoose.Types.ObjectId())}/capa-${lang}.${tipo === 'png' ? 'png' : 'jpg'}`;
  const url = await subir(buffer, caminho, tipo === 'png' ? 'image/png' : 'image/jpeg');
  const anterior = await Episode.findOneAndUpdate(
    { _id: alvo.episode._id, ...alvo.guarda },
    { $set: { [`thumbnailByLang.${lang}`]: url } },
    { new: false }
  ).select('thumbnailByLang').lean();
  if (!anterior) {
    await apagarSeNosso(url);
    throw erro(409, 'O episódio mudou durante o envio (foi enviado para aprovação ou apagado). Nada foi alterado.');
  }
  await apagarSeNosso(anterior.thumbnailByLang?.[lang]);
  return { thumbnailByLang: (await Episode.findById(alvo.episode._id).select('thumbnailByLang').lean()).thumbnailByLang };
}

async function removerCapaDoEpisodio({ user, episodeId, idioma: lang }) {
  idioma(lang);
  const alvo = await alvoDoEpisodio(user, episodeId);
  const anterior = await Episode.findOneAndUpdate(
    { _id: alvo.episode._id, ...alvo.guarda, [`thumbnailByLang.${lang}`]: { $nin: ['', null] } },
    { $set: { [`thumbnailByLang.${lang}`]: '' } },
    { new: false }
  ).select('thumbnailByLang').lean();
  if (!anterior) throw erro(404, 'Não há capa neste idioma.');
  await apagarSeNosso(anterior.thumbnailByLang?.[lang]);
  return { thumbnailByLang: (await Episode.findById(alvo.episode._id).select('thumbnailByLang').lean()).thumbnailByLang };
}

async function salvarCapaDaObra({ user, seriesId, idioma: lang, buffer }) {
  idioma(lang);
  const alvo = await alvoDaObra(user, seriesId);
  const tipo = await conferirCapa(buffer);
  exigirBunny();
  const caminho = `${pastaDaObra(alvo.series)}/capas/capa-${lang}-${sufixoUnico()}.${tipo === 'png' ? 'png' : 'jpg'}`;
  const url = await subir(buffer, caminho, tipo === 'png' ? 'image/png' : 'image/jpeg');
  const anterior = await Series.findOneAndUpdate(
    { _id: alvo.series._id, ...alvo.guarda },
    { $set: { [`coverByLang.${lang}`]: url } },
    { new: false }
  ).select('coverByLang').lean();
  if (!anterior) {
    await apagarSeNosso(url);
    throw erro(409, 'A obra mudou durante o envio (foi enviada para aprovação ou apagada). Nada foi alterado.');
  }
  await apagarSeNosso(anterior.coverByLang?.[lang]);
  return { coverByLang: (await Series.findById(alvo.series._id).select('coverByLang').lean()).coverByLang };
}

async function removerCapaDaObra({ user, seriesId, idioma: lang }) {
  idioma(lang);
  const alvo = await alvoDaObra(user, seriesId);
  const anterior = await Series.findOneAndUpdate(
    { _id: alvo.series._id, ...alvo.guarda, [`coverByLang.${lang}`]: { $nin: ['', null] } },
    { $set: { [`coverByLang.${lang}`]: '' } },
    { new: false }
  ).select('coverByLang').lean();
  if (!anterior) throw erro(404, 'Não há capa neste idioma.');
  await apagarSeNosso(anterior.coverByLang?.[lang]);
  return { coverByLang: (await Series.findById(alvo.series._id).select('coverByLang').lean()).coverByLang };
}

module.exports = {
  IDIOMAS, LEGENDA_MAX_BYTES, CAPA_MAX_BYTES,
  paraWebVtt,
  salvarLegenda, removerLegenda,
  salvarCapaDoEpisodio, removerCapaDoEpisodio,
  salvarCapaDaObra, removerCapaDaObra,
};
