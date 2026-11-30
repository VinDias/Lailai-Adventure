/**
 * Fase 7, C (estorno automático): o painel de royalties mostra os estornos do
 * mês no bloco do Bilhete de Cinema, e avisa quando são de compra de mês
 * anterior (o repasse daquele mês já fechado precisa de desconto).
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom';

vi.mock('../../services/api', () => ({
  api: {
    getRoyaltyReport: vi.fn(), getRoyaltyPeriods: vi.fn(), closeRoyaltyPeriod: vi.fn(),
    verifyRoyaltyIntegrity: vi.fn(), downloadRoyaltyCsv: vi.fn(), setAdsenseRevenue: vi.fn(),
  },
}));
import { api } from '../../services/api';
import RoyaltiesPanel from '../../components/Admin/RoyaltiesPanel';

const base = {
  period: '2026-11', channels: [], totalPoints: 0, adImpressions: 0, premiumUsers: 0, cpm: 0, perSub: 0,
  grossRevenue: 0, authorShare: 0.6, poolSuggested: 0, closedPeriod: null,
  superReader: { porCanal: [], totalAutorCents: 0, totalPlataformaCents: 0, totalApoios: 0 },
};
beforeEach(() => { vi.clearAllMocks(); (api.getRoyaltyPeriods as any).mockResolvedValue([]); });
afterEach(cleanup);

const bilhete = (estornos: any) => ({ porCanal: [], totalAutorCents: 0, totalPlataformaCents: 0, totalCompras: 0, estornos });

describe('RoyaltiesPanel: estornos do bilhete', () => {
  it('mostra quantos estornos e quanto saiu do repasse do autor', async () => {
    (api.getRoyaltyReport as any).mockResolvedValue({ ...base, bilhete: bilhete({ quantidade: 2, autorCents: 1040, deMesAnterior: { quantidade: 0, autorCents: 0 } }) });
    render(<RoyaltiesPanel />);
    const aviso = await screen.findByTestId('bilhete-estornos');
    expect(aviso.textContent).toMatch(/Estornos feitos neste mês: 2/);
    expect(aviso.textContent).toMatch(/R\$ 10,40 do autor saiu do repasse/);
    expect(aviso.textContent).not.toMatch(/meses anteriores/);
  });

  it('estorno de compra de mês anterior pede desconto no repasse daquele mês', async () => {
    (api.getRoyaltyReport as any).mockResolvedValue({ ...base, bilhete: bilhete({ quantidade: 1, autorCents: 520, deMesAnterior: { quantidade: 1, autorCents: 520 } }) });
    render(<RoyaltiesPanel />);
    const aviso = await screen.findByTestId('bilhete-estornos');
    expect(aviso.textContent).toMatch(/1 são de compras de meses anteriores \(R\$ 5,20\)/);
  });

  it('sem estorno, a linha não aparece', async () => {
    (api.getRoyaltyReport as any).mockResolvedValue({ ...base, bilhete: bilhete({ quantidade: 0, autorCents: 0, deMesAnterior: { quantidade: 0, autorCents: 0 } }) });
    render(<RoyaltiesPanel />);
    await waitFor(() => expect(screen.getByTestId('royalties-bilhete')).toBeInTheDocument());
    expect(screen.queryByTestId('bilhete-estornos')).toBeNull();
  });
});
