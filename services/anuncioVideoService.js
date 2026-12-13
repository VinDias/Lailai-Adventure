/**
 * Vídeo do anúncio da Lorflux enviado no cadastro do Painel Admin (fase 8,
 * item 2 da proposta 804486).
 *
 * O caminho é o mesmo do vídeo do episódio enviado pelo autor
 * (services/videoAutorService.js): o arquivo vai do navegador DIRETO ao Bunny
 * Stream (TUS), sem passar pela VPS. O servidor só:
 *   1. confere tamanho e formato (e a duração e a proporção que a tela leu do
 *      arquivo) ANTES de o vídeo existir no Bunny: acima de 50 MB, nada sobe;
 *   2. cria o vídeo vazio e entrega uma autorização curta só para ele (a
 *      chave da biblioteca nunca vai ao navegador);
 *   3. depois da conversão (o Bunny converte para H.264), confere de novo a
 *      duração e a proporção com as medidas do Bunny; fora do limite, o vídeo
 *      sai do Bunny e o cadastro mostra o motivo;
 *   4. diz ao site o que tocar: o MP4 de 720p ou a playlist HLS (o player
 *      limita a 720x1280), com a URL assinada como a do episódio.
 * As regras (10 s, 9:16, 50 MB, formatos, teto de 720x1280) estão em
 * shared/regrasVideoAnuncio.mjs, as mesmas da tela.
 *
 * REGRA QUE NÃO PODE SE PERDER: aviso do Bunny sobre vídeo de anúncio NUNCA
 * mexe em episódio. O webhook (routes/bunnyWebhook.js) pergunta aqui primeiro
 * (`aplicarAvisoDoBunny`); se o vídeo é de anúncio, responde e para.
 *
 * Numeração do Bunny: o webhook usa uma (0 na fila, 1 processando, 2
 * convertendo, 3 PRONTO, 4 UMA resolução pronta, 5 falhou...) e o objeto do
 * vídeo outra (0 criado, 1 enviado, 2 processando, 3 convertendo, 4 PRONTO,
 * 5 erro, 6 envio falhou, 7 e 8 preparo). Por isso o aviso do webhook aqui só
 * quer dizer "olhe de novo": a decisão é sempre pela consulta ao vídeo
 * (bunnyStream.getVideo), que traz também as medidas.
 */
const AnuncioVideo = require('../models/AnuncioVideo');
const Ad = require('../models/Ad');
const bunnyStream = require('../utils/bunnyStream');
const { urlAssinada } = require('../utils/assinaturaCdnBunny');
const logger = require('../utils/logger');

let regras = null;
async function carregarRegras() {
  if (!regras) regras = await import('../shared/regrasVideoAnuncio.mjs');
  return regras;
}

// 50 MB a 28 KB/s: meia hora cobre até conexão ruim de celular, e o anúncio é
// enviado só pelo admin. Sem renovação.
const VALIDADE_SEGUNDOS = 30 * 60;
// Entre duas consultas ao Bunny pelo mesmo vídeo (a tela pergunta enquanto ele converte).
const INTERVALO_DE_CONSULTA_MS = 5000;
// Vídeo enviado e nunca salvo em anúncio (o admin fechou o cadastro): sai depois disto.
const IDADE_DO_ORFAO_MS = 24 * 60 * 60 * 1000;
// A URL assinada que o site recebe vale o mesmo que a do episódio.
const VALIDADE_DA_URL_S = 4 * 60 * 60;

const EM_ANDAMENTO = ['enviando', 'processando'];
const FINAIS_COM_FALHA = ['recusado', 'erro'];
// Numeração do OBJETO do vídeo (GET /videos/:id).
const ESTADO_DO_OBJETO = { 0: 'enviando', 1: 'processando', 2: 'processando', 3: 'processando', 4: 'pronto', 5: 'erro', 6: 'erro', 7: 'processando', 8: 'processando' };

const MOTIVO_CONVERSAO = 'A conversão do vídeo falhou no Bunny. Confira se o arquivo abre no computador e envie de novo.';
const MOTIVO_ENVIO = 'O envio do arquivo ao Bunny falhou. Envie de novo.';
const MOTIVO_SUMIU = 'O vídeo não foi encontrado no Bunny. Envie de novo.';

function erro(status, mensagem, extra = {}) {
  const e = new Error(mensagem);
  e.status = status;
  Object.assign(e, extra);
  return e;
}

function numeroOuNada(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** O que a tela do cadastro vê do vídeo. */
function resumo(doc) {
  if (!doc) return null;
  return {
    videoId: doc.videoId,
    estado: doc.estado,
    motivo: doc.motivo || null,
    duracao: doc.medido?.duracao ?? doc.informado?.duracao ?? null,
    largura: doc.medido?.largura ?? doc.informado?.largura ?? null,
    altura: doc.medido?.altura ?? doc.informado?.altura ?? null,
    pronto: doc.estado === 'pronto',
  };
}

/** URLs assinadas do que tocar e da capa, ou null sem CDN configurado. */
function urlsDoVideo(doc, agoraS = Math.floor(Date.now() / 1000)) {
  const hostname = process.env.BUNNY_CDN_HOSTNAME;
  if (!hostname || !doc || doc.estado !== 'pronto' || !doc.arquivo) return null;
  const chave = process.env.BUNNY_TOKEN_KEY;
  const expira = agoraS + VALIDADE_DA_URL_S;
  // Sem a chave do token (desenvolvimento), endereço sem assinatura: o vídeo
  // do anúncio é público, a assinatura aqui só protege contra uso de fora.
  const url = (arquivo) => (chave
    ? urlAssinada({ hostname, chave, videoId: doc.videoId, arquivo, expira })
    : `https://${hostname}/${doc.videoId}/${arquivo}`);
  return { video: url(doc.arquivo), capa: doc.capa ? url(doc.capa) : null };
}

async function apagarDoBunny(videoId) {
  try {
    await bunnyStream.deleteVideo(videoId);
  } catch (e) {
    logger.error(`[AnuncioVideo] Vídeo ${videoId} ficou no Bunny (falha ao apagar)`, e);
  }
}

/** Apaga o vídeo do Bunny e o registro. Quem chama garante que nenhum anúncio usa. */
async function apagar(videoId) {
  if (!videoId) return;
  const doc = await AnuncioVideo.findOneAndDelete({ videoId: String(videoId) }).lean();
  // Recusado e erro já saíram do Bunny quando falharam.
  if (doc && !FINAIS_COM_FALHA.includes(doc.estado)) await apagarDoBunny(doc.videoId);
}

/**
 * Vídeos enviados há mais de um dia e que nenhum anúncio usa (o admin fechou
 * o cadastro sem salvar e a tela não conseguiu avisar). Roda a cada pedido de
 * envio novo; falha aqui não impede o envio.
 */
async function limparOrfaos(agora = Date.now()) {
  const velhos = await AnuncioVideo.find({ createdAt: { $lt: new Date(agora - IDADE_DO_ORFAO_MS) } }).select('videoId').limit(20).lean();
  for (const v of velhos) {
    const emUso = await Ad.exists({ video_id: v.videoId });
    if (!emUso) await apagar(v.videoId);
  }
}

/**
 * Autorização para o navegador enviar o vídeo do anúncio direto ao Bunny.
 * `duracao`, `largura` e `altura` são o que a tela leu do arquivo (podem
 * faltar: o navegador nem sempre lê); se vierem, já valem aqui.
 */
async function autorizarEnvio({ tamanho, tipo, nome, duracao, largura, altura, adminId }) {
  const r = await carregarRegras();
  const tipoAceito = r.tipoDoArquivo({ type: tipo, name: nome });
  const doArquivo = r.conferirArquivo({ tamanho, tipo: tipoAceito });
  if (doArquivo.length > 0) {
    const status = doArquivo.some(p => p.codigo === 'tamanho' && Number.isInteger(tamanho) && tamanho > r.LIMITE_BYTES) ? 413 : 400;
    throw erro(status, doArquivo[0].mensagem, { problemas: doArquivo });
  }
  const dasMedidas = r.conferirMedidas({ duracao, largura, altura });
  if (dasMedidas.length > 0) throw erro(400, dasMedidas[0].mensagem, { problemas: dasMedidas });
  if (!bunnyStream.isConfigured()) throw erro(503, 'O envio de vídeo não está configurado no servidor.');

  await limparOrfaos().catch(e => logger.error('[AnuncioVideo] Falha ao limpar vídeos não salvos', e));

  let videoId;
  try {
    videoId = await bunnyStream.createVideo(`Anúncio - ${String(nome || 'video')}`.slice(0, 200));
  } catch (e) {
    logger.error('[AnuncioVideo] Falha ao criar o vídeo no Bunny Stream', e);
    throw erro(502, 'Não foi possível preparar o envio do vídeo. Tente de novo.');
  }

  const expira = Math.floor(Date.now() / 1000) + VALIDADE_SEGUNDOS;
  await AnuncioVideo.create({
    videoId,
    estado: 'enviando',
    nomeArquivo: nome ? String(nome).slice(0, 200) : undefined,
    tamanho,
    tipo: tipoAceito,
    informado: { duracao: numeroOuNada(duracao), largura: numeroOuNada(largura), altura: numeroOuNada(altura) },
    autorizadoAte: new Date(expira * 1000),
    criadoPor: adminId || undefined,
  });

  return {
    videoId,
    libraryId: bunnyStream.libraryId(),
    endpoint: bunnyStream.ENDPOINT_TUS,
    assinatura: bunnyStream.assinaturaTus(videoId, expira),
    expira,
    validadeSegundos: VALIDADE_SEGUNDOS,
    tamanhoMaximo: r.LIMITE_BYTES,
  };
}

/**
 * Pergunta ao Bunny como o vídeo está e grava. Só mexe em vídeo que ainda não
 * terminou: pronto, recusado e erro não voltam atrás (dois avisos do webhook
 * chegando fora de ordem não desfazem o pronto).
 */
async function atualizarPeloBunny(videoId) {
  const id = String(videoId);
  let video;
  try {
    video = await bunnyStream.getVideo(id);
  } catch (e) {
    logger.error(`[AnuncioVideo] Falha ao consultar o vídeo ${id} no Bunny`, e);
    await AnuncioVideo.updateOne({ videoId: id, estado: { $in: EM_ANDAMENTO } }, { $set: { consultadoEm: new Date() } });
    return AnuncioVideo.findOne({ videoId: id }).lean();
  }

  const set = { consultadoEm: new Date() };
  let apagarDepois = false;
  if (!video) {
    Object.assign(set, { estado: 'erro', motivo: MOTIVO_SUMIU });
  } else {
    const estado = ESTADO_DO_OBJETO[video.status] ?? 'processando';
    if (estado === 'erro') {
      Object.assign(set, { estado: 'erro', motivo: video.status === 6 ? MOTIVO_ENVIO : MOTIVO_CONVERSAO });
      apagarDepois = true;
    } else if (estado === 'pronto') {
      const r = await carregarRegras();
      const medido = { duracao: numeroOuNada(video.length), largura: numeroOuNada(video.width), altura: numeroOuNada(video.height), rotacao: Number(video.rotation) || 0 };
      const ef = r.dimensoesEfetivas(medido);
      set.medido = { ...medido, largura: ef.largura, altura: ef.altura };
      const problemas = r.conferirMedidas(medido, { duracaoInteira: true });
      if (problemas.length > 0) {
        Object.assign(set, { estado: 'recusado', motivo: problemas.map(p => p.mensagem).join(' ') });
        apagarDepois = true;
      } else {
        if (!medido.duracao || !medido.largura || !medido.altura) {
          logger.warn(`[AnuncioVideo] O Bunny não informou as medidas do vídeo ${id} (length ${video.length}, ${video.width}x${video.height}); ficou só a conferência da tela.`);
        }
        Object.assign(set, {
          estado: 'pronto',
          motivo: null,
          arquivo: r.escolherArquivoParaTocar({ resolucoes: video.availableResolutions, mp4: video.hasMP4Fallback }),
          capa: video.thumbnailFileName || null,
        });
      }
    } else {
      set.estado = estado;
    }
  }

  const gravou = await AnuncioVideo.updateOne({ videoId: id, estado: { $in: EM_ANDAMENTO } }, { $set: set });
  if (gravou.modifiedCount > 0 && apagarDepois) await apagarDoBunny(id);
  if (gravou.modifiedCount > 0 && set.estado && set.estado !== 'enviando' && set.estado !== 'processando') {
    logger.info(`[AnuncioVideo] Vídeo ${id}: ${set.estado}${set.motivo ? ` (${set.motivo})` : ''}`);
  }
  return AnuncioVideo.findOne({ videoId: id }).lean();
}

/**
 * Aviso do Bunny (webhook ou consulta manual do admin) sobre `videoGuid`.
 * Devolve o vídeo de anúncio, já atualizado, ou null se o vídeo não é de
 * anúncio (quem chamou segue o caminho do episódio).
 */
async function aplicarAvisoDoBunny(videoGuid) {
  if (!videoGuid) return null;
  const doc = await AnuncioVideo.findOne({ videoId: String(videoGuid) }).lean();
  if (!doc) return null;
  if (!EM_ANDAMENTO.includes(doc.estado)) return doc;
  return atualizarPeloBunny(doc.videoId);
}

/** Estado para a tela; enquanto converte, confere com o Bunny (no máximo a cada poucos segundos). */
async function consultar(videoId) {
  let doc = await AnuncioVideo.findOne({ videoId: String(videoId) }).lean();
  if (!doc) return null;
  const recente = doc.consultadoEm && Date.now() - new Date(doc.consultadoEm).getTime() < INTERVALO_DE_CONSULTA_MS;
  if (EM_ANDAMENTO.includes(doc.estado) && !recente && bunnyStream.isConfigured()) {
    doc = await atualizarPeloBunny(doc.videoId);
  }
  return doc;
}

/**
 * Confere o vídeo que o admin quer gravar no anúncio. Vale enquanto envia,
 * converte ou pronto; recusado e erro voltam com o motivo.
 */
async function conferirParaSalvar(videoId) {
  if (typeof videoId !== 'string' || !videoId.trim()) throw erro(400, 'Vídeo inválido.');
  const doc = await AnuncioVideo.findOne({ videoId: videoId.trim() }).lean();
  if (!doc) throw erro(400, 'O vídeo deste anúncio não foi encontrado. Envie o vídeo de novo.');
  if (FINAIS_COM_FALHA.includes(doc.estado)) throw erro(400, doc.motivo || MOTIVO_CONVERSAO);
  return doc;
}

/** Descarta um vídeo enviado e não salvo (o admin trocou ou fechou o cadastro). */
async function descartar(videoId) {
  const id = String(videoId || '');
  const doc = await AnuncioVideo.findOne({ videoId: id }).lean();
  if (!doc) return { descartado: false };
  if (await Ad.exists({ video_id: id })) throw erro(409, 'Este vídeo está num anúncio salvo. Tire o vídeo do anúncio e salve.');
  await apagar(id);
  return { descartado: true };
}

/** Os vídeos dos anúncios, por videoId (para a lista do admin e para o site). */
async function porVideoId(ads, filtro = {}) {
  const ids = [...new Set(ads.map(a => a && a.video_id).filter(Boolean))];
  if (ids.length === 0) return new Map();
  const docs = await AnuncioVideo.find({ videoId: { $in: ids }, ...filtro }).lean();
  return new Map(docs.map(d => [d.videoId, d]));
}

/**
 * Lista do admin: cada anúncio com o resumo do vídeo (e a prévia assinada,
 * quando pronto). Vídeo ainda convertendo é conferido com o Bunny aqui
 * também, para o estado andar mesmo sem webhook e com o cadastro fechado.
 */
async function anexarAosAnunciosDoAdmin(ads) {
  const mapa = await porVideoId(ads);
  const emAndamento = [...mapa.values()].filter(d => EM_ANDAMENTO.includes(d.estado));
  if (emAndamento.length > 0 && bunnyStream.isConfigured()) {
    await Promise.all(emAndamento.map(async d => {
      const recente = d.consultadoEm && Date.now() - new Date(d.consultadoEm).getTime() < INTERVALO_DE_CONSULTA_MS;
      if (recente) return;
      const novo = await atualizarPeloBunny(d.videoId).catch(() => null);
      if (novo) mapa.set(d.videoId, novo);
    }));
  }
  return ads.map(ad => {
    if (!ad.video_id) return ad;
    const doc = mapa.get(ad.video_id);
    const urls = urlsDoVideo(doc);
    return {
      ...ad,
      video: doc ? { ...resumo(doc), video_url: urls?.video ?? null, capa_url: urls?.capa ?? null } : { videoId: ad.video_id, estado: 'erro', motivo: MOTIVO_SUMIU, pronto: false },
    };
  });
}

/**
 * O que o site recebe (GET /api/content/ads). Anúncio sem vídeo enviado sai
 * exatamente como antes. Com vídeo enviado:
 * - pronto: `video_url` é a URL assinada do que tocar e `capa_url` a capa do
 *   Bunny (usada quando não há imagem);
 * - ainda convertendo ou recusado: sem `video_url` (com imagem, o anúncio sai
 *   só com a imagem; sem imagem, não sai).
 * Anúncio sem imagem e sem vídeo para tocar não sai.
 *
 * Aqui é o lugar do filtro por formato (banner x tela cheia), se o cliente
 * aprovar o adicional: o banner já pede só anúncio com imagem
 * (utils/escolherAnuncio.ts, cabeNoLugar).
 */
async function prepararParaOSite(ads) {
  const prontos = await porVideoId(ads, { estado: 'pronto' });
  const saida = [];
  for (const ad of ads) {
    let item = ad;
    if (ad.video_id) {
      const urls = urlsDoVideo(prontos.get(ad.video_id));
      const { video_url: _antigo, ...semUrlAntiga } = ad;
      item = urls ? { ...semUrlAntiga, video_url: urls.video, capa_url: urls.capa } : semUrlAntiga;
    }
    if (item.image_url || item.video_url) saida.push(item);
  }
  return saida;
}

module.exports = {
  autorizarEnvio,
  atualizarPeloBunny,
  aplicarAvisoDoBunny,
  consultar,
  conferirParaSalvar,
  descartar,
  apagar,
  limparOrfaos,
  resumo,
  urlsDoVideo,
  anexarAosAnunciosDoAdmin,
  prepararParaOSite,
  VALIDADE_SEGUNDOS,
  VALIDADE_DA_URL_S,
  IDADE_DO_ORFAO_MS,
};
