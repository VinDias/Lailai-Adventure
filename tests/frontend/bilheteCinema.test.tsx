/**
 * Fase 7, frente C: o que o leitor e o admin veem do Bilhete de Cinema.
 * components/ConteudoBloqueado.tsx (oferta e compra), utils/videoDoEpisodio.ts
 * (oferta vinda da lista), utils/bilheteForm.ts (preço e data do painel),
 * utils/bilheteReturn.ts + components/BilheteThanks.tsx (volta do checkout) e
 * components/SeloOriginal.tsx.
 *
 * O QUE GARANTE
 * - a oferta só aparece para quem tem conta e não assina, e só se a obra vende;
 * - o clique abre o checkout do Stripe com a OBRA certa, mostra "abrindo" e,
 *   se falhar, mostra o erro e deixa tentar de novo;
 * - o preço em reais do painel vira centavos inteiros, e lixo é recusado;
 * - a data de saída é o fim do dia de São Paulo;
 * - o retorno ?bilhete=success/cancelled é reconhecido, lixo não.
 * O QUE NÃO GARANTE: o Stripe de verdade nem o servidor (tests/backend/bilheteCinema.test.js).
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';

vi.mock('../../config/api', () => ({ default: 'http://localhost:3000' }));
vi.mock('../../services/api', () => ({ api: { criarSessaoBilhete: vi.fn() } }));
import { api } from '../../services/api';
import ConteudoBloqueado from '../../components/ConteudoBloqueado';
import BilheteThanks from '../../components/BilheteThanks';
import SeloOriginal from '../../components/SeloOriginal';
import { videoDoEpisodio, ofertaDeBilhete } from '../../utils/videoDoEpisodio';
import { precoParaCents, centsParaPreco, diaParaIso, isoParaDia } from '../../utils/bilheteForm';
import { parseBilheteReturn } from '../../utils/bilheteReturn';

const OBRA = { title: 'Obra Fechada', cover_image: 'https://cdn.example/c.jpg', bilhete: { seriesId: 'serie-9', priceCents: 650 } };
const abrir = (motivo: 'login_necessario' | 'assinatura_necessaria', obra: any = OBRA) =>
  render(<ConteudoBloqueado motivo={motivo} obra={obra} onCriarConta={vi.fn()} onAssinar={vi.fn()} onClose={vi.fn()} />);

let assign: ReturnType<typeof vi.fn>;
const locationOriginal = window.location;
beforeEach(() => {
  vi.mocked(api.criarSessaoBilhete).mockReset();
  assign = vi.fn();
  Object.defineProperty(window, 'location', { configurable: true, value: { ...locationOriginal, assign } });
});
afterEach(() => { Object.defineProperty(window, 'location', { configurable: true, value: locationOriginal }); });

describe('convite com o bilhete', () => {
  it('conta sem assinatura: oferece o bilhete com o preço da obra, junto do convite a assinar', () => {
    abrir('assinatura_necessaria');
    expect(screen.getByTestId('bilhete-comprar')).toHaveTextContent('Comprar o bilhete desta obra · R$6,50');
    expect(screen.getByText(/enquanto ela estiver no catálogo/)).toBeInTheDocument();
    expect(screen.getByText('Quero assinar')).toBeInTheDocument();
  });

  it('visitante (sem conta) só é convidado a criar conta; obra sem oferta não mostra o botão', () => {
    const { unmount } = abrir('login_necessario');
    expect(screen.queryByTestId('bilhete-comprar')).toBeNull();
    unmount();
    abrir('assinatura_necessaria', { title: 'Sem bilhete', cover_image: 'x' });
    expect(screen.queryByTestId('bilhete-comprar')).toBeNull();
  });

  it('o clique pede a sessão da obra certa e leva ao checkout do Stripe; o botão trava enquanto abre', async () => {
    vi.mocked(api.criarSessaoBilhete).mockResolvedValue({ url: 'https://checkout.stripe.com/c/pay/abc' });
    abrir('assinatura_necessaria');
    fireEvent.click(screen.getByTestId('bilhete-comprar'));
    expect(screen.getByTestId('bilhete-comprar')).toHaveTextContent('Abrindo o pagamento...');
    expect(screen.getByTestId('bilhete-comprar')).toBeDisabled();
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://checkout.stripe.com/c/pay/abc'));
    expect(api.criarSessaoBilhete).toHaveBeenCalledTimes(1);
    expect(api.criarSessaoBilhete).toHaveBeenCalledWith('serie-9');
  });

  it('falha ao abrir o pagamento: mostra o erro, não navega e deixa tentar de novo', async () => {
    vi.mocked(api.criarSessaoBilhete).mockRejectedValueOnce(new Error('Você já tem o bilhete desta obra.')).mockResolvedValueOnce({ url: 'https://checkout.stripe.com/c/pay/2' });
    abrir('assinatura_necessaria');
    fireEvent.click(screen.getByTestId('bilhete-comprar'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Não foi possível abrir o pagamento'));
    expect(assign).not.toHaveBeenCalled();
    expect(screen.getByTestId('bilhete-comprar')).not.toBeDisabled();
    fireEvent.click(screen.getByTestId('bilhete-comprar'));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://checkout.stripe.com/c/pay/2'));
  });
});

describe('oferta que vem da lista de episódios', () => {
  it('obra fechada com preço leva a oferta ao convite; sem preço ou em andamento, não', () => {
    expect(ofertaDeBilhete({ _id: 's1', isFechada: true, bilhetePrecoCents: 650 })).toEqual({ bilhete: { seriesId: 's1', priceCents: 650 } });
    expect(ofertaDeBilhete({ _id: 's1', isFechada: false, bilhetePrecoCents: 650 })).toEqual({});
    expect(ofertaDeBilhete({ _id: 's1', isFechada: true, bilhetePrecoCents: null })).toEqual({});
    expect(ofertaDeBilhete({ _id: 's1', isFechada: true, bilhetePrecoCents: 0 })).toEqual({});
    expect(ofertaDeBilhete(undefined)).toEqual({});

    const v = videoDoEpisodio({ _id: 'e1', title: 'Ep', bloqueio: 'assinatura_necessaria' }, { _id: 's1', title: 'Obra', genre: 'x', isFechada: true, bilhetePrecoCents: 650 }, 'vcine', 10);
    expect(v.bloqueio?.obra?.bilhete).toEqual({ seriesId: 's1', priceCents: 650 });
  });
});

describe('formulário do painel', () => {
  it('preço em reais vira centavos inteiros; vazio é "não vende"; lixo é recusado', () => {
    expect(precoParaCents('6,50')).toBe(650);
    expect(precoParaCents('6.50')).toBe(650);
    expect(precoParaCents('7')).toBe(700);
    expect(precoParaCents('R$ 7,5')).toBe(750);
    expect(precoParaCents('0,99')).toBe(99);
    expect(precoParaCents('')).toBeNull();
    expect(precoParaCents('   ')).toBeNull();
    for (const lixo of ['abc', '6,505', '-3', '1.000,00', '6,,5']) expect(precoParaCents(lixo), lixo).toBeNaN();
  });

  it('centavos voltam para o texto do campo', () => {
    expect(centsParaPreco(650)).toBe('6,50');
    expect(centsParaPreco(700)).toBe('7,00');
    expect(centsParaPreco(5)).toBe('0,05');
    expect(centsParaPreco(null)).toBe('');
    expect(centsParaPreco(0)).toBe('');
    expect(precoParaCents(centsParaPreco(1234))).toBe(1234);
  });

  it('a data de saída é o fim do dia em São Paulo e volta ao mesmo dia', () => {
    expect(diaParaIso('2026-12-31')).toBe('2027-01-01T02:59:59.000Z');
    expect(isoParaDia('2027-01-01T02:59:59.000Z')).toBe('2026-12-31');
    expect(diaParaIso('')).toBeNull();
    expect(diaParaIso('31/12/2026')).toBeNull();
    expect(isoParaDia(null)).toBe('');
    expect(isoParaDia('lixo')).toBe('');
  });
});

describe('volta do checkout e selo', () => {
  it('?bilhete=success e cancelled são reconhecidos; o resto não', () => {
    expect(parseBilheteReturn('?bilhete=success')).toBe('success');
    expect(parseBilheteReturn('bilhete=cancelled&x=1')).toBe('cancelled');
    expect(parseBilheteReturn('?bilhete=hack')).toBeNull();
    expect(parseBilheteReturn('?superreader=success')).toBeNull();
    expect(parseBilheteReturn('')).toBeNull();
  });

  it('o cartão de retorno avisa que pode levar alguns segundos e fecha', () => {
    const onClose = vi.fn();
    render(<BilheteThanks onClose={onClose} />);
    expect(screen.getByText('Bilhete confirmado')).toBeInTheDocument();
    expect(screen.getByText(/alguns segundos/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'FECHAR' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('o selo diz Lorflux Original', () => {
    render(<SeloOriginal />);
    expect(screen.getByTestId('selo-original')).toHaveTextContent('Lorflux Original');
  });
});
