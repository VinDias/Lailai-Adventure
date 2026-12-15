/**
 * Classificação dos anúncios que já existiam antes do campo `formato`
 * (projeto 805228): "os anúncios que já existem são classificados sozinhos
 * pela proporção da imagem". Regra em shared/formatosAnuncio.mjs.
 *
 * Roda na subida do servidor (server.js), depois de ele já estar atendendo, e
 * pelo scripts/classificarFormatoAnuncios.js (que sem --apply só mostra).
 *
 * - Só olha anúncio SEM formato, e a gravação confere isso de novo: o formato
 *   que o admin escolheu nunca é trocado.
 * - Imagem que não abre (fora do ar, endereço errado) não grava nada: o
 *   anúncio segue aparecendo nos dois lugares, como antes, até a próxima
 *   subida ou até o admin escolher no cadastro.
 */
const Ad = require('../models/Ad');
const logger = require('../utils/logger');

const PRAZO_MS = 15000;
const LIMITE_BYTES = 30 * 1024 * 1024;

const preenchido = (v) => typeof v === 'string' && v.trim() !== '';

/** Largura e altura da imagem como ela aparece (com a rotação da câmera). Lança se não der para ler. */
async function medirImagem(url) {
  if (!/^https?:\/\//i.test(url)) throw new Error('endereço da imagem não é http(s)');
  const resposta = await fetch(url, { signal: AbortSignal.timeout(PRAZO_MS) });
  if (!resposta.ok) throw new Error(`a imagem respondeu ${resposta.status}`);
  if (Number(resposta.headers.get('content-length')) > LIMITE_BYTES) throw new Error('imagem grande demais');
  const { width, height, orientation } = await require('sharp')(Buffer.from(await resposta.arrayBuffer())).metadata();
  if (!width || !height) throw new Error('imagem sem medidas');
  return orientation >= 5 ? { largura: height, altura: width } : { largura: width, altura: height };
}

/**
 * @param {{ dryRun?: boolean, medir?: (url: string) => Promise<{ largura: number, altura: number }> }} [opcoes]
 * @returns {Promise<Array<{ id: string, titulo: string, formato: string | null, largura?: number, altura?: number, motivo: string, gravado: boolean }>>}
 */
async function classificarAnunciosAntigos({ dryRun = false, medir = medirImagem } = {}) {
  const { classificarFormato } = await import('../shared/formatosAnuncio.mjs');
  const ads = await Ad.find({ formato: null }).select('title image_url video_url video_id').lean();
  const relatorio = [];
  for (const ad of ads) {
    const temVideo = preenchido(ad.video_id) || preenchido(ad.video_url);
    const item = { id: String(ad._id), titulo: ad.title, formato: null, motivo: 'tem vídeo', gravado: false };
    if (!temVideo) {
      try {
        Object.assign(item, await medir(ad.image_url || ''));
        item.motivo = `imagem ${item.largura}x${item.altura}`;
      } catch (e) {
        item.motivo = `imagem não lida: ${e.message}`;
      }
    }
    item.formato = classificarFormato({ temVideo, ...item });
    if (item.formato && !dryRun) {
      const r = await Ad.updateOne({ _id: ad._id, formato: null }, { $set: { formato: item.formato } }, { timestamps: false });
      item.gravado = r.modifiedCount > 0;
    }
    relatorio.push(item);
  }
  return relatorio;
}

/** Na subida do servidor: nunca derruba nem atrasa nada; só registra no log. */
async function classificarNaSubida() {
  try {
    for (const i of await classificarAnunciosAntigos()) {
      if (i.formato) logger.info(`[AnuncioFormato] "${i.titulo}" (${i.id}): ${i.formato} (${i.motivo})`);
      else logger.warn(`[AnuncioFormato] "${i.titulo}" (${i.id}) ficou sem formato: ${i.motivo}. Escolha o formato no cadastro.`);
    }
  } catch (e) {
    logger.error('[AnuncioFormato] Classificação dos anúncios antigos falhou', e);
  }
}

module.exports = { classificarAnunciosAntigos, classificarNaSubida, medirImagem };
