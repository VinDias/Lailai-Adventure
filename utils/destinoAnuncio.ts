/**
 * Destino interno do anúncio (projeto 805968 da 99): o anúncio que abre uma
 * obra ou um capítulo da Lorflux, sem sair da plataforma.
 *
 * O servidor resolve o destino na hora de mostrar (services/anuncioDestinoService.js)
 * e manda um destes três; o clique NÃO abre aba nova: avisa o App por um
 * evento da janela, e o App troca para a aba certa e abre a obra ou o capítulo.
 *  - capitulo: abre o capítulo (capítulo pago segue a mesma regra de sempre);
 *  - obra: abre a obra;
 *  - catalogo: a obra saiu do ar, volta para o catálogo (página segura).
 */
export type DestinoDoAnuncio =
  | { tipo: 'capitulo'; seriesId: string; contentType: string; episodeId: string }
  | { tipo: 'obra'; seriesId: string; contentType: string }
  | { tipo: 'catalogo' };

export const EVENTO_DESTINO_ANUNCIO = 'lorflux:destino-anuncio';

const TIPOS = ['capitulo', 'obra', 'catalogo'];

/** O destino interno do anúncio, ou null (anúncio de fora ou sem destino). */
export function destinoInterno(ad: any): DestinoDoAnuncio | null {
  const d = ad?.destino;
  if (!d || typeof d !== 'object' || !TIPOS.includes(d.tipo)) return null;
  if (d.tipo !== 'catalogo' && (typeof d.seriesId !== 'string' || !d.seriesId)) return null;
  if (d.tipo === 'capitulo' && (typeof d.episodeId !== 'string' || !d.episodeId)) return null;
  return d as DestinoDoAnuncio;
}

/** O anúncio leva a algum lugar ao ser clicado? (link de fora ou destino interno) */
export function anuncioClicavel(ad: any): boolean {
  return !!(destinoInterno(ad) || ad?.link_url);
}

/** Pede ao App para abrir o destino interno. */
export function abrirDestinoDoAnuncio(destino: DestinoDoAnuncio) {
  window.dispatchEvent(new CustomEvent<DestinoDoAnuncio>(EVENTO_DESTINO_ANUNCIO, { detail: destino }));
}
