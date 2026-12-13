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
 *
 * Revisão de 13/12/2026 (defeitos achados por revisor separado):
 * - trocar um vídeo que já toca por outro ainda convertendo não se salva
 *   (`conferirTroca`): antes o antigo era apagado no salvar e, se o novo
 *   fosse recusado, o anúncio ficava sem vídeo nenhum;
 * - apagar é Bunny primeiro, registro depois; falha no Bunny deixa o
 *   registro para a varredura tentar de novo (antes o vídeo ficava lá para
 *   sempre, sem registro);
 * - a varredura periódica (`varrerVideos`, a cada 10 minutos) confere no
 *   Bunny o vídeo convertendo sem notícia (webhook perdido) e limpa os
 *   órfãos, com a consulta já sem os vídeos em uso;
 * - vídeo que nem a tela nem o Bunny conseguiram medir é recusado: sem
 *   medida, o limite de 10 s e o 9:16 não foram conferidos.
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
// Varredura periódica: de quanto em quanto tempo, quantos vídeos por vez, e
// depois de quanto tempo sem notícia um vídeo convertendo é conferido no Bunny.
const INTERVALO_DA_VARREDURA_MS = 10 * 60 * 1000;
const LOTE = 20;
const SEM_NOTICIA_MS = 2 * 60 * 1000;

const EM_ANDAMENTO = ['enviando', 'processando'];
const FINAIS_COM_FALHA = ['recusado', 'erro'];
// Numeração do OBJETO do vídeo (GET /videos/:id).
const ESTADO_DO_OBJETO = { 0: 'enviando', 1: 'processando', 2: 'processando', 3: 'processando', 4: 'pronto', 5: 'erro', 6: 'erro', 7: 'processando', 8: 'processando' };

const MOTIVO_CONVERSAO = 'A conversão do vídeo falhou no Bunny. Confira se o arquivo abre no computador e envie de novo.';
const MOTIVO_ENVIO = 'O envio do arquivo ao Bunny falhou. Envie de novo.';
const MOTIVO_SUMIU = 'O vídeo não foi encontrado no Bunny. Envie de novo.';
const MOTIVO_TROCA = 'O vídeo novo ainda está convertendo. Para o anúncio não ficar sem o vídeo que já toca, a troca só é salva quando o novo ficar pronto.';
const motivoSemMedidas = (faltou) => `Não deu para conferir ${faltou.join(' e ')} do vídeo: o navegador não leu o arquivo e o Bunny não informou. Exporte em MP4 (vertical 9:16, até 10 s) e envie de novo.`;

const preenchido = (v) => typeof v === 'string' && v.trim() !== '';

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

/** Tira o vídeo do Bunny (404 conta como tirado). true se saiu. */
async function apagarDoBunny(videoId) {
  try {
    await bunnyStream.deleteVideo(videoId);
    return true;
  } catch (e) {
    logger.error(`[AnuncioVideo] Vídeo ${videoId} ficou no Bunny (falha ao apagar); a varredura tenta de novo`, e);
    return false;
  }
}

/** Tira do Bunny o vídeo que falhou (recusado, erro) e marca; o registro fica pelo motivo. */
async function tirarDoBunny(videoId) {
  const saiu = await apagarDoBunny(videoId);
  await AnuncioVideo.updateOne({ videoId }, { $set: saiu ? { foraDoBunny: true } : { tentouApagarEm: new Date() } });
  return saiu;
}

/**
 * Apaga o vídeo do Bunny e, só depois, o registro. Bunny sem responder: o
 * registro fica, com a hora da tentativa, e a varredura tenta de novo.
 * Quem chama garante que nenhum anúncio usa. Devolve true se apagou.
 */
async function apagar(videoId) {
  if (!videoId) return true;
  const id = String(videoId);
  const doc = await AnuncioVideo.findOne({ videoId: id }).select('foraDoBunny').lean();
  if (!doc) return true;
  if (!doc.foraDoBunny && !(await apagarDoBunny(id))) {
    await AnuncioVideo.updateOne({ videoId: id }, { $set: { tentouApagarEm: new Date() } });
    return false;
  }
  await AnuncioVideo.deleteOne({ videoId: id });
  return true;
}

/**
 * Vídeos enviados há mais de um dia que nenhum anúncio usa (o admin fechou a
 * aba sem salvar, a rede caiu) saem; e o que falhou (recusado, erro) e não
 * saiu do Bunny na hora sai agora. A consulta já deixa de fora os vídeos em
 * uso: com 20 anúncios com vídeo, a janela de 20 só via vídeos em uso e o
 * órfão nunca saía. Quem já tentou e falhou vai para o fim da fila.
 */
async function limparOrfaos(agora = Date.now()) {
  const emUso = (await Ad.distinct('video_id')).filter(Boolean);
  const orfaos = await AnuncioVideo.find({ createdAt: { $lt: new Date(agora - IDADE_DO_ORFAO_MS) }, videoId: { $nin: emUso } })
    .sort({ tentouApagarEm: 1, createdAt: 1 }).select('videoId').limit(LOTE).lean();
  for (const v of orfaos) {
    // Conferido de novo: o anúncio pode ter sido salvo agora.
    if (!(await Ad.exists({ video_id: v.videoId }))) await apagar(v.videoId);
  }
  const presos = await AnuncioVideo.find({ estado: { $in: FINAIS_COM_FALHA }, foraDoBunny: { $ne: true } })
    .sort({ tentouApagarEm: 1, createdAt: 1 }).select('videoId').limit(LOTE).lean();
  for (const v of presos) await tirarDoBunny(v.videoId);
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

  // A limpeza dos vídeos não salvos é da varredura periódica (varrerVideos):
  // aqui ela prendia o pedido enquanto o Bunny apagava, um por um.
  let videoId;
  try {
    videoId = await bunnyStream.createVideo(`Anúncio - ${String(nome || 'video')}`.slice(0, 200));
  } catch (e) {
    logger.error('[AnuncioVideo] Falha ao criar o vídeo no Bunny Stream', e);
    throw erro(502, 'Não foi possível preparar o envio do vídeo. Tente de novo.');
  }

  const expira = Math.floor(Date.now() / 1000) + VALIDADE_SEGUNDOS;
  try {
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
  } catch (e) {
    // Sem o registro, ninguém acharia depois este vídeo vazio no Bunny.
    await apagarDoBunny(videoId);
    throw e;
  }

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
 * O que nem a tela (antes do envio) nem o Bunny (depois da conversão) mediu.
 * Sem nenhuma das duas medidas, o limite não foi conferido por ninguém
 * (arquivo que o navegador não lê e que o Bunny devolve sem duração ou
 * tamanho): o vídeo não pode virar pronto.
 */
async function oQueNinguemMediu(videoId, medido) {
  const doc = await AnuncioVideo.findOne({ videoId }).select('informado').lean();
  const tela = (doc && doc.informado) || {};
  const faltou = [];
  if (!medido.duracao && !numeroOuNada(tela.duracao)) faltou.push('a duração');
  const proporcaoDoBunny = medido.largura && medido.altura;
  const proporcaoDaTela = numeroOuNada(tela.largura) && numeroOuNada(tela.altura);
  if (!proporcaoDoBunny && !proporcaoDaTela) faltou.push('a proporção');
  return faltou;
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
    // Se o 404 foi passageiro e o vídeo segue lá, apagar resolve (404 conta como apagado).
    apagarDepois = true;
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
      const faltou = problemas.length > 0 ? [] : await oQueNinguemMediu(id, medido);
      if (problemas.length > 0) {
        Object.assign(set, { estado: 'recusado', motivo: problemas.map(p => p.mensagem).join(' ') });
        apagarDepois = true;
      } else if (faltou.length > 0) {
        Object.assign(set, { estado: 'recusado', motivo: motivoSemMedidas(faltou) });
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
  if (gravou.modifiedCount > 0 && apagarDepois) await tirarDoBunny(id);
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

/**
 * Confere o vídeo novo que a edição põe no anúncio `ad` (como está salvo).
 * Se o anúncio já toca um vídeo (o enviado, pronto, ou o endereço antigo),
 * a troca só vale com o novo pronto: o antigo é apagado ao salvar, e o novo
 * ainda pode ser recusado na conversão.
 */
async function conferirTroca(ad, novoId) {
  const doc = await conferirParaSalvar(novoId);
  if (doc.estado === 'pronto') return doc;
  const noAr = ad.video_id
    ? Boolean(await AnuncioVideo.exists({ videoId: ad.video_id, estado: 'pronto' }))
    : preenchido(ad.video_url);
  if (noAr) throw erro(409, MOTIVO_TROCA);
  return doc;
}

/** Descarta um vídeo enviado e não salvo (o admin trocou ou fechou o cadastro). */
async function descartar(videoId) {
  const id = String(videoId || '');
  const doc = await AnuncioVideo.findOne({ videoId: id }).lean();
  if (!doc) return { descartado: false };
  if (await Ad.exists({ video_id: id })) throw erro(409, 'Este vídeo está num anúncio salvo. Tire o vídeo do anúncio e salve.');
  if (!(await apagar(id))) throw erro(502, 'O Bunny não respondeu agora; o vídeo sai sozinho mais tarde.');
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

/**
 * Varredura periódica (a cada 10 minutos e na subida do servidor):
 * - vídeo convertendo sem notícia há 2 minutos é conferido no Bunny. O site
 *   só lê o banco: com o aviso do webhook perdido, o anúncio ficava sem o
 *   vídeo até alguém abrir a aba Anúncios;
 * - os órfãos e o que falhou e ficou no Bunny saem (limparOrfaos).
 * `agora` só para os testes.
 */
async function varrerVideos(agora = Date.now()) {
  if (!bunnyStream.isConfigured()) return;
  const limite = new Date(agora - SEM_NOTICIA_MS);
  const parados = await AnuncioVideo.find({
    estado: { $in: EM_ANDAMENTO },
    createdAt: { $lt: limite },
    $or: [{ consultadoEm: null }, { consultadoEm: { $lt: limite } }],
  }).sort({ consultadoEm: 1 }).select('videoId').limit(LOTE).lean();
  for (const v of parados) {
    await atualizarPeloBunny(v.videoId).catch(e => logger.error(`[AnuncioVideo] Falha ao conferir o vídeo ${v.videoId}`, e));
  }
  await limparOrfaos(agora);
}

let timerDaVarredura = null;
function iniciarVarreduraDosVideos() {
  if (process.env.NODE_ENV === 'test') return; // mesma guarda das outras varreduras
  if (timerDaVarredura) return;
  const rodar = () => varrerVideos().catch(e => logger.error('[AnuncioVideo] Varredura falhou', e && e.message));
  timerDaVarredura = setInterval(rodar, INTERVALO_DA_VARREDURA_MS);
  if (typeof timerDaVarredura.unref === 'function') timerDaVarredura.unref();
  // Uma linha no log ao subir: é por ela que se confere, depois de um deploy,
  // que a varredura está ligada.
  logger.info(`[AnuncioVideo] Varredura dos vídeos de anúncio ligada (a cada ${INTERVALO_DA_VARREDURA_MS / 60000} min)`);
  rodar();
}

module.exports = {
  autorizarEnvio,
  atualizarPeloBunny,
  aplicarAvisoDoBunny,
  consultar,
  conferirParaSalvar,
  conferirTroca,
  descartar,
  apagar,
  limparOrfaos,
  varrerVideos,
  iniciarVarreduraDosVideos,
  resumo,
  urlsDoVideo,
  anexarAosAnunciosDoAdmin,
  prepararParaOSite,
  VALIDADE_SEGUNDOS,
  VALIDADE_DA_URL_S,
  IDADE_DO_ORFAO_MS,
};
