/**
 * Fase 7 B3 — ordem de veiculação dos anúncios próprios do banco:
 * primeiro os de terceiros, depois a promoção das produções da Lorflux.
 * (O espaço do Google AdSense vem antes de tudo, decidido em components/Ads.tsx.)
 * Dentro do mesmo grupo o sorteio é aleatório. Anúncio antigo sem `tipo` vale
 * como terceiro.
 */
export function escolherAnuncio<T extends { tipo?: string }>(ads: T[], sorteio: () => number = Math.random): T | null {
  if (!ads || ads.length === 0) return null;
  const terceiros = ads.filter(a => a.tipo !== 'promocao');
  const grupo = terceiros.length > 0 ? terceiros : ads;
  return grupo[Math.floor(sorteio() * grupo.length)] ?? null;
}

/**
 * Onde o anúncio aparece: o banner horizontal dos feeds (components/Ads.tsx)
 * ou o anúncio de tela cheia, pulável, antes do episódio e da leitura
 * (components/AdComponent.tsx).
 */
export type LugarDoAnuncio = 'banner' | 'tela_cheia';

/**
 * Fase 8, item 2: o banner do feed NUNCA toca vídeo, então só entra anúncio
 * com imagem (desde a fase 8 o anúncio com vídeo pode não ter imagem). A tela
 * cheia toca o vídeo ou mostra a imagem; o servidor já tirou da lista o
 * anúncio sem nenhum dos dois (services/anuncioVideoService.js).
 *
 * Projeto 805228: o anúncio só aparece no lugar do formato escolhido no
 * cadastro. Anúncio antigo ainda sem formato segue nos dois, como antes.
 */
export function cabeNoLugar(ad: { image_url?: string | null; video_url?: string | null; formato?: string | null } | null | undefined, lugar: LugarDoAnuncio): boolean {
  if (!ad) return false;
  if (ad.formato && ad.formato !== lugar) return false;
  if (lugar === 'banner') return Boolean(ad.image_url);
  return Boolean(ad.image_url || ad.video_url);
}
