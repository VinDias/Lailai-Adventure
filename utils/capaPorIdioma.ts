import type { Lang } from '../i18n/translations';

/**
 * Capa por idioma (Fase 7, frente B, item 2). O autor pode mandar uma capa
 * para cada idioma da obra e do episódio; sem a do idioma de quem está
 * olhando, vale a original (`cover_image` na obra, `thumbnail` no episódio).
 * Texto vazio ou só espaços conta como "sem capa neste idioma".
 */
function doIdioma(mapa: Partial<Record<Lang, string>> | null | undefined, lang: Lang): string | undefined {
  const url = mapa?.[lang];
  return typeof url === 'string' && url.trim() !== '' ? url : undefined;
}

export function capaDaObra(
  obra: { cover_image?: string; coverByLang?: Partial<Record<Lang, string>> | null } | null | undefined,
  lang: Lang
): string | undefined {
  return doIdioma(obra?.coverByLang, lang) ?? obra?.cover_image;
}

export function capaDoEpisodio(
  ep: { thumbnail?: string; thumbnailByLang?: Partial<Record<Lang, string>> | null } | null | undefined,
  lang: Lang
): string | undefined {
  return doIdioma(ep?.thumbnailByLang, lang) ?? ep?.thumbnail;
}
