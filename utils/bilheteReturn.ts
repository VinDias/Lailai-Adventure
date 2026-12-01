/**
 * Retorno do checkout do Bilhete de Cinema (Fase 7, frente C): o Stripe volta
 * para `/?bilhete=success` ou `/?bilhete=cancelled` (success_url e cancel_url
 * de services/bilheteService.js). Mesmo molde de utils/superReaderReturn.ts.
 */
export type BilheteReturn = 'success' | 'cancelled';

export function parseBilheteReturn(search: string): BilheteReturn | null {
  const valor = new URLSearchParams(search).get('bilhete');
  return valor === 'success' || valor === 'cancelled' ? valor : null;
}
