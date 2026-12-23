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
export function linkDaColecao(id: string, loc: { hostname: string; origin: string } = window.location, versao?: string): string {
  const noSite = /(^|\.)lorflux\.com$/i.test(loc.hostname);
  // ?v=<versão da coleção>: o WhatsApp e o Facebook guardam o cartão por endereço;
  // sem isto, trocar a capa não muda o cartão de um link já compartilhado.
  const v = versao ? `?v=${encodeURIComponent(versao)}` : '';
  return `${noSite ? SITE : loc.origin}${PREFIXO}${id}${v}`;
}

/**
 * O id da coleção de um endereço COMPLETO (o `targetURL` que o Chrome entrega
 * ao app), ou null. Só vale o endereço do site da Lorflux ou da origem de onde
 * se está: um link de outro domínio não abre coleção.
 */
export function colecaoIdDoEndereco(endereco: string, origemAtual: string = window.location.origin): string | null {
  let url: URL;
  try { url = new URL(endereco, origemAtual); } catch { return null; }
  const daLorflux = /(^|\.)lorflux\.com$/i.test(url.hostname) && url.protocol === 'https:';
  if (!daLorflux && url.origin !== origemAtual) return null;
  return colecaoIdDaUrl(url.pathname);
}

type LaunchParamsLike = { targetURL?: string | null };
type LaunchQueueLike = { setConsumer: (fn: (p: LaunchParamsLike) => void) => void };

/**
 * App Android JÁ ABERTO (relato do Vin, 21/12/2026): tocar no link da coleção
 * só trazia o app para a frente, na aba em que ele estava, porque o Chrome
 * entrega o endereço novo pela fila de abertura (`window.launchQueue`) em vez
 * de recarregar a página, e o site só lia o endereço ao carregar. Aqui o site
 * passa a ouvir essa fila e abre a coleção quando o endereço é de uma.
 * Navegador sem `launchQueue` (site comum, iPhone): não faz nada.
 */
export function ouvirAberturaComAppAberto(abrir: (id: string) => void, w: any = window): void {
  const fila: LaunchQueueLike | undefined = w && w.launchQueue;
  if (!fila || typeof fila.setConsumer !== 'function') return;
  fila.setConsumer((params) => {
    const id = params && params.targetURL ? colecaoIdDoEndereco(params.targetURL, w.location?.origin) : null;
    if (id) abrir(id);
  });
}
