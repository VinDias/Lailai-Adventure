/**
 * Conversões do formulário do Bilhete de Cinema no Gerenciar Conteúdo (Fase 7,
 * frente C). O admin digita o preço em reais ("6,50") e a data de saída como
 * dia; o servidor guarda centavos inteiros e um instante UTC.
 */

/** "6,50", "6.50", "7", "R$ 7,5" -> centavos inteiros. Vazio -> null. Lixo -> NaN. */
export function precoParaCents(texto: string): number | null {
  const limpo = String(texto ?? '').replace(/R\$/gi, '').replace(/\s/g, '');
  if (limpo === '') return null;
  if (!/^\d+([.,]\d{1,2})?$/.test(limpo)) return NaN;
  const [reais, centavos = ''] = limpo.replace(',', '.').split('.');
  return Number(reais) * 100 + Number(centavos.padEnd(2, '0'));
}

/** 650 -> "6,50"; 700 -> "7,00"; null -> "". */
export function centsParaPreco(cents: number | null | undefined): string {
  if (!Number.isInteger(cents) || (cents as number) <= 0) return '';
  const c = cents as number;
  return `${Math.trunc(c / 100)},${String(c % 100).padStart(2, '0')}`;
}

/** "2026-12-31" -> fim desse dia em São Paulo, em ISO (UTC). Vazio -> null. */
export function diaParaIso(dia: string): string | null {
  if (!dia) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) return null;
  const d = new Date(`${dia}T23:59:59-03:00`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** ISO -> "AAAA-MM-DD" no fuso de São Paulo (o dia que o admin escolheu). */
export function isoParaDia(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
}
