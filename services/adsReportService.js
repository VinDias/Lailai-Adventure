/**
 * Fase 7 B3 — relatório de anúncios do mês, por tipo.
 * Lê o log de eventos (ad_impression / ad_click, sem os marcados como fraude)
 * e junta com o cadastro do anúncio. 'terceiro' = anúncio de quem paga;
 * 'promocao' = divulgação das produções da Lorflux. O AdSense não aparece
 * aqui: o Google mede por conta própria (a receita dele entra pelo painel de
 * royalties, informada pelo admin).
 */
const EngagementEvent = require('../models/EngagementEvent');
const Ad = require('../models/Ad');

const ctr = (imp, clk) => (imp > 0 ? clk / imp : 0);

async function buildAdsReport(range) {
  const rows = await EngagementEvent.aggregate([
    { $match: {
      type: { $in: ['ad_impression', 'ad_click'] },
      flagged: false,
      adId: { $ne: null },
      createdAt: { $gte: range.start, $lt: range.end },
    } },
    { $group: { _id: { adId: '$adId', type: '$type' }, n: { $sum: 1 } } },
  ]);
  const porAd = new Map();
  for (const r of rows) {
    const k = String(r._id.adId);
    if (!porAd.has(k)) porAd.set(k, { impressions: 0, clicks: 0 });
    porAd.get(k)[r._id.type === 'ad_impression' ? 'impressions' : 'clicks'] = r.n;
  }

  const ads = await Ad.find({}).select('title advertiser tipo isActive').lean();
  const grupos = { terceiro: [], promocao: [] };
  for (const ad of ads) {
    const tipo = ad.tipo === 'promocao' ? 'promocao' : 'terceiro';
    const m = porAd.get(String(ad._id)) || { impressions: 0, clicks: 0 };
    grupos[tipo].push({
      adId: ad._id, title: ad.title, advertiser: ad.advertiser || '', isActive: ad.isActive,
      impressions: m.impressions, clicks: m.clicks, ctr: ctr(m.impressions, m.clicks),
    });
  }
  const resumo = (lista) => {
    const impressions = lista.reduce((s, a) => s + a.impressions, 0);
    const clicks = lista.reduce((s, a) => s + a.clicks, 0);
    return { impressions, clicks, ctr: ctr(impressions, clicks), anuncios: lista.sort((a, b) => b.impressions - a.impressions) };
  };
  return { terceiros: resumo(grupos.terceiro), promocao: resumo(grupos.promocao) };
}

module.exports = { buildAdsReport };
