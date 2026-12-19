/**
 * Link único da coleção (projeto 806283 da 99): `/colecao/<id>`.
 *
 * O SERVIDOR devolve as tags Open Graph nesse caminho (utils/metaColecao.js),
 * e o app Android (TWA, host www.lorflux.com) abre o link no app quando está
 * instalado. O endereço compartilhado é sempre o do `www`: o app só captura
 * esse host, e o apex (lorflux.com) abriria no navegador mesmo com o app.
 */
const PREFIXO = '/colecao/';
const SITE = 'https://www.lorflux.com';

/** O id da coleção de um caminho `/colecao/<id>` (com ou sem barra no fim), ou null. */
export function colecaoIdDaUrl(pathname: string): string | null {
  const m = /^\/colecao\/([0-9a-fA-F]{24})\/?$/.exec(pathname || '');
  return m ? m[1] : null;
}

/** O endereço para compartilhar. Fora do domínio da Lorflux (desenvolvimento) usa a origem de onde se está. */
export function linkDaColecao(id: string, loc: { hostname: string; origin: string } = window.location): string {
  const noSite = /(^|\.)lorflux\.com$/i.test(loc.hostname);
  return `${noSite ? SITE : loc.origin}${PREFIXO}${id}`;
}
