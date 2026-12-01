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
