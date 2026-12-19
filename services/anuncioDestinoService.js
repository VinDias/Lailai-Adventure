/**
 * Destino interno do anúncio (projeto 805968 da 99, opção 2: obra ou capítulo).
 *
 * No cadastro do anúncio, o botão "+" ao lado da URL de destino abre a busca
 * das obras da Lorflux; o admin escolhe a obra inteira ou um capítulo. O
 * anúncio guarda só os IDs (`obra_id`, `capitulo_id`), nunca a URL pronta: o
 * site resolve o destino na hora de mostrar (`resolverParaOSite`), então
 * renomear a obra ou mudar o capítulo de lugar não quebra o anúncio, e:
 *  - capítulo despublicado ou apagado: o clique cai na obra;
 *  - obra despublicada ou apagada: o clique cai no catálogo (página segura).
 * O campo de link continua para anunciante de fora; com destino interno ele
 * fica vazio (um anúncio leva a um lugar só).
 */
const mongoose = require('mongoose');
const Series = require('../models/Series');
const Episode = require('../models/Episode');

const POR_PAGINA = 20;
const LINK_E_OBRA = 'O anúncio leva a um lugar só: escolha a obra da Lorflux ou o link de fora, não os dois.';
const TIPOS_DE_OBRA = ['hqcine', 'vcine', 'hiqua'];

function erro(status, mensagem) {
  const e = new Error(mensagem);
  e.status = status;
  return e;
}

const vazio = (v) => v === undefined || v === null || v === '';
const escaparRegex = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function pagina(valor) {
  const n = Number.parseInt(valor, 10);
  return Number.isInteger(n) && n >= 1 ? Math.min(n, 1000) : 1;
}

function textoDeBusca(q) {
  return typeof q === 'string' ? q.trim().slice(0, 100) : '';
}

/**
 * Confere o destino que chega no cadastro (POST) ou na edição (PUT) e devolve
 * os campos prontos para gravar. `atual` é o anúncio salvo (edição) ou null.
 * Regras:
 *  - capítulo sem obra é 400; capítulo de outra obra é 400;
 *  - obra ou capítulo que não existe é 400 (ID malformado também);
 *  - trocar a obra sem mandar capítulo tira o capítulo antigo;
 *  - tirar a obra (null) tira o capítulo;
 *  - com obra, `link_url` vira vazio; obra e link de fora no mesmo pedido é 400.
 * Devolve `null` quando o corpo não toca no destino.
 */
async function validarDestino(corpo, atual = null) {
  const tocaObra = Object.prototype.hasOwnProperty.call(corpo, 'obra_id');
  const tocaCapitulo = Object.prototype.hasOwnProperty.call(corpo, 'capitulo_id');
  if (!tocaObra && !tocaCapitulo) return null;

  const obraAtual = atual && atual.obra_id ? String(atual.obra_id) : null;
  const obra = tocaObra ? (vazio(corpo.obra_id) ? null : String(corpo.obra_id)) : obraAtual;
  let capitulo;
  if (tocaCapitulo) capitulo = vazio(corpo.capitulo_id) ? null : String(corpo.capitulo_id);
  else if (obra && obra === obraAtual) capitulo = atual && atual.capitulo_id ? String(atual.capitulo_id) : null;
  else capitulo = null;

  if (!obra) {
    if (capitulo) throw erro(400, 'Escolha a obra antes do capítulo.');
    return { obra_id: null, capitulo_id: null };
  }
  if (!vazio(corpo.link_url) && String(corpo.link_url).trim() !== '') throw erro(400, LINK_E_OBRA);
  // A obra e o capítulo JÁ SALVOS no anúncio passam mesmo que tenham sido
  // apagados depois: editar o título ou a data não pode ser barrado por isso
  // (o site já leva ao catálogo ou à obra). Só o que é escolhido agora é conferido.
  const mesmaObra = obra === obraAtual;
  const mesmoCapitulo = !!capitulo && mesmaObra && !!atual && capitulo === (atual.capitulo_id ? String(atual.capitulo_id) : null);
  if (!mesmaObra) {
    if (!mongoose.Types.ObjectId.isValid(obra)) throw erro(400, 'Obra não encontrada.');
    if (!(await Series.exists({ _id: obra }))) throw erro(400, 'Obra não encontrada.');
  }
  if (capitulo && !mesmoCapitulo) {
    if (!mongoose.Types.ObjectId.isValid(capitulo)) throw erro(400, 'Capítulo não encontrado.');
    const ep = await Episode.findById(capitulo).select('seriesId').lean();
    if (!ep) throw erro(400, 'Capítulo não encontrado.');
    if (String(ep.seriesId) !== obra) throw erro(400, 'Este capítulo não é da obra escolhida.');
  }
  return { obra_id: obra, capitulo_id: capitulo, link_url: '' };
}

/** Busca das obras para o seletor do admin: por título, 20 por página. */
async function buscarObras({ q, pagina: p } = {}) {
  const texto = textoDeBusca(q);
  const filtro = texto ? { title: { $regex: escaparRegex(texto), $options: 'i' } } : {};
  const n = pagina(p);
  const itens = await Series.find(filtro)
    .select('title cover_image content_type isPublished')
    .sort({ isPublished: -1, title: 1 })
    .skip((n - 1) * POR_PAGINA)
    .limit(POR_PAGINA + 1)
    .lean();
  return {
    itens: itens.slice(0, POR_PAGINA).map(s => ({
      _id: String(s._id), title: s.title, cover_image: s.cover_image || null,
      content_type: s.content_type, isPublished: s.isPublished === true,
    })),
    pagina: n,
    temMais: itens.length > POR_PAGINA,
  };
}

/**
 * Capítulos de uma obra para o seletor: busca por título ou pelo número
 * ("12" acha o capítulo 12), 20 por página, na ordem de leitura.
 */
async function capitulosDaObra(seriesId, { q, pagina: p } = {}) {
  if (!mongoose.Types.ObjectId.isValid(seriesId)) throw erro(404, 'Obra não encontrada.');
  if (!(await Series.exists({ _id: seriesId }))) throw erro(404, 'Obra não encontrada.');
  const texto = textoDeBusca(q);
  const filtro = { seriesId };
  if (texto) {
    const ou = [{ title: { $regex: escaparRegex(texto), $options: 'i' } }];
    if (/^\d+$/.test(texto)) ou.push({ episode_number: Number(texto) });
    filtro.$or = ou;
  }
  const n = pagina(p);
  const [itens, total] = await Promise.all([
    Episode.find(filtro)
      .select('title episode_number status')
      .sort({ order_index: 1, episode_number: 1 })
      .skip((n - 1) * POR_PAGINA)
      .limit(POR_PAGINA + 1)
      .lean(),
    Episode.countDocuments(filtro),
  ]);
  return {
    itens: itens.slice(0, POR_PAGINA).map(e => ({
      _id: String(e._id), title: e.title, episode_number: e.episode_number,
      publicado: e.status === 'published',
    })),
    pagina: n,
    total,
    temMais: itens.length > POR_PAGINA,
  };
}

async function mapear(Modelo, ids, campos, extra = {}) {
  const unicos = [...new Set(ids.filter(Boolean).map(String))];
  if (unicos.length === 0) return new Map();
  const docs = await Modelo.find({ _id: { $in: unicos }, ...extra }).select(campos).lean();
  return new Map(docs.map(d => [String(d._id), d]));
}

/**
 * Lista pública (GET /api/content/ads): cada anúncio com obra ganha `destino`
 * resolvido AGORA, com o que está publicado:
 *  { tipo: 'capitulo', seriesId, contentType, episodeId }
 *  { tipo: 'obra', seriesId, contentType }
 *  { tipo: 'catalogo' }   (a obra saiu do ar: página segura)
 * Os IDs crus (`obra_id`, `capitulo_id`) não saem para o site.
 */
async function resolverParaOSite(ads) {
  const obras = await mapear(Series, ads.map(a => a.obra_id), 'content_type isPublished', { isPublished: true });
  const caps = await mapear(Episode, ads.map(a => a.capitulo_id), 'seriesId status', { status: 'published' });
  return ads.map(ad => {
    const { obra_id, capitulo_id, ...resto } = ad;
    if (!obra_id) return resto;
    const obra = obras.get(String(obra_id));
    if (!obra || !TIPOS_DE_OBRA.includes(obra.content_type)) return { ...resto, destino: { tipo: 'catalogo' } };
    const base = { seriesId: String(obra_id), contentType: obra.content_type };
    const cap = capitulo_id ? caps.get(String(capitulo_id)) : null;
    if (cap && String(cap.seriesId) === String(obra_id)) {
      return { ...resto, destino: { tipo: 'capitulo', ...base, episodeId: String(capitulo_id) } };
    }
    return { ...resto, destino: { tipo: 'obra', ...base } };
  });
}

/**
 * Lista do admin: nome da obra e do capítulo escolhidos, para a tela mostrar
 * "Abre: Obra X, capítulo 3" na edição e na lista.
 */
async function anexarRotulos(ads) {
  const obras = await mapear(Series, ads.map(a => a.obra_id), 'title isPublished');
  const caps = await mapear(Episode, ads.map(a => a.capitulo_id), 'title episode_number status');
  return ads.map(ad => {
    if (!ad.obra_id) return ad;
    const obra = obras.get(String(ad.obra_id));
    const cap = ad.capitulo_id ? caps.get(String(ad.capitulo_id)) : null;
    return {
      ...ad,
      destino_rotulo: {
        obra: obra ? obra.title : null,
        obraPublicada: !!(obra && obra.isPublished),
        capitulo: cap ? { title: cap.title, episode_number: cap.episode_number, publicado: cap.status === 'published' } : null,
      },
    };
  });
}

module.exports = {
  validarDestino,
  LINK_E_OBRA,
  buscarObras,
  capitulosDaObra,
  resolverParaOSite,
  anexarRotulos,
  POR_PAGINA,
};
