/**
 * Fase 7 B3: ordem de veiculação (Google AdSense, depois anúncio de terceiros,
 * depois promoção da Lorflux), espaço do Google que só aparece com ID do bloco
 * e consentimento, relatório de anúncios e receita do AdSense no painel de royalties.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { escolherAnuncio } from '../../utils/escolherAnuncio';

vi.mock('../../services/api', () => ({
  api: {
    getPublicSettings: vi.fn(),
    getRandomAd: vi.fn(),
    trackAdImpression: vi.fn(),
    trackAdClick: vi.fn(),
    getAdsReport: vi.fn(),
    getRoyaltyReport: vi.fn(),
    getRoyaltyPeriods: vi.fn(),
    setAdsenseRevenue: vi.fn(),
    closeRoyaltyPeriod: vi.fn(),
    verifyRoyaltyIntegrity: vi.fn(),
    downloadRoyaltyCsv: vi.fn(),
  },
}));
vi.mock('../../utils/consent', async (orig) => ({
  ...(await orig<any>()),
  hasAdConsent: vi.fn(),
  loadAdSense: vi.fn(),
}));

import { api } from '../../services/api';
import { hasAdConsent } from '../../utils/consent';
import Ads from '../../components/Ads';
import AdsReport from '../../components/Admin/AdsReport';
import RoyaltiesPanel from '../../components/Admin/RoyaltiesPanel';

beforeEach(() => {
  vi.clearAllMocks();
  (api.getRoyaltyPeriods as any).mockResolvedValue([]);
});
afterEach(cleanup);

describe('escolherAnuncio: terceiros antes da promoção', () => {
  const terceiro = { id: 't', tipo: 'terceiro' };
  const antigo: { id: string; tipo?: string } = { id: 'a' }; // anúncio de antes da Fase 7, sem tipo
  const promo = { id: 'p', tipo: 'promocao' };

  it('com terceiro e promoção, só o terceiro é sorteado, qualquer que seja o sorteio', () => {
    for (const r of [0, 0.3, 0.5, 0.99]) {
      expect(escolherAnuncio([promo, terceiro, promo], () => r)).toBe(terceiro);
    }
  });
  it('anúncio sem tipo conta como terceiro', () => {
    expect(escolherAnuncio([promo, antigo], () => 0.9)).toBe(antigo);
  });
  it('sem terceiro, a promoção entra; sem nada, null', () => {
    expect(escolherAnuncio([promo], () => 0.5)).toBe(promo);
    expect(escolherAnuncio([])).toBeNull();
  });
});

describe('espaço de anúncio do feed (Ads)', () => {
  const promo = { _id: 'p1', title: 'Nova série da Lorflux', image_url: 'https://x.com/p.png', tipo: 'promocao' };

  it('sem ID do bloco do AdSense: o espaço do Google não aparece e entra a promoção da Lorflux', async () => {
    (hasAdConsent as any).mockReturnValue(true);
    (api.getPublicSettings as any).mockResolvedValue({ adsense_client_id: 'ca-pub-1234567890123456', adsense_slot_id: '' });
    (api.getRandomAd as any).mockResolvedValue(promo);
    const { container } = render(<Ads />);
    await waitFor(() => expect(screen.getByAltText('Nova série da Lorflux')).toBeInTheDocument());
    expect(container.querySelector('ins.adsbygoogle')).toBeNull();
  });

  it('com ID do bloco e consentimento: o Google vem primeiro e a promoção não aparece', async () => {
    (hasAdConsent as any).mockReturnValue(true);
    (api.getPublicSettings as any).mockResolvedValue({ adsense_client_id: 'ca-pub-1234567890123456', adsense_slot_id: '1234567890' });
    (api.getRandomAd as any).mockResolvedValue(promo);
    const { container } = render(<Ads />);
    await waitFor(() => expect(container.querySelector('ins.adsbygoogle')).not.toBeNull());
    expect(container.querySelector('ins.adsbygoogle')?.getAttribute('data-ad-slot')).toBe('1234567890');
    expect(screen.queryByAltText('Nova série da Lorflux')).toBeNull();
    expect(api.trackAdImpression).not.toHaveBeenCalled();
  });

  it('com ID mas sem consentimento (LGPD): cai no anúncio próprio', async () => {
    (hasAdConsent as any).mockReturnValue(false);
    (api.getPublicSettings as any).mockResolvedValue({ adsense_slot_id: '1234567890' });
    (api.getRandomAd as any).mockResolvedValue(promo);
    const { container } = render(<Ads />);
    await waitFor(() => expect(screen.getByAltText('Nova série da Lorflux')).toBeInTheDocument());
    expect(container.querySelector('ins.adsbygoogle')).toBeNull();
  });
});

describe('relatório de anúncios do mês', () => {
  it('mostra terceiros e promoção separados, com impressões, cliques e CTR', async () => {
    (api.getAdsReport as any).mockResolvedValue({
      terceiros: { impressions: 4, clicks: 1, ctr: 0.25, anuncios: [{ adId: 'a', title: 'Marca X', advertiser: 'Marca', impressions: 4, clicks: 1, ctr: 0.25 }] },
      promocao: { impressions: 2, clicks: 0, ctr: 0, anuncios: [{ adId: 'b', title: 'Obra nova', advertiser: '', impressions: 2, clicks: 0, ctr: 0 }] },
    });
    render(<AdsReport />);
    await waitFor(() => expect(screen.getByText('Marca X')).toBeInTheDocument());
    expect(screen.getByText('Anúncios de terceiros')).toBeInTheDocument();
    expect(screen.getByText('Promoção das produções da Lorflux')).toBeInTheDocument();
    expect(screen.getByText('4 imp · 1 cliques · CTR 25,00%')).toBeInTheDocument();
    expect(screen.getByText('Obra nova')).toBeInTheDocument();
  });
});

describe('receita do AdSense no painel de royalties', () => {
  const base = {
    period: '2026-11', channels: [], totalPoints: 0, adImpressions: 0, premiumUsers: 0, cpm: 0, perSub: 0,
    grossRevenue: 0, authorShare: 0.6, poolSuggested: 0, closedPeriod: null,
    superReader: { porCanal: [], totalAutorCents: 0, totalPlataformaCents: 0, totalApoios: 0 },
  };

  it('mostra 60/40 e o rateio por canal em centavos convertidos para reais', async () => {
    (api.getRoyaltyReport as any).mockResolvedValue({
      ...base,
      adsense: { informada: true, receitaCents: 12345, authorShare: 0.6, autorCents: 7407, plataformaCents: 4938, naoRateadoCents: 0,
        porCanal: [{ channelId: 'c1', channelName: 'Canal Um', share: 1, autorCents: 7407 }] },
    });
    render(<RoyaltiesPanel />);
    await waitFor(() => expect(screen.getByText('Google AdSense — receita do mês')).toBeInTheDocument());
    expect(screen.getAllByText('R$ 123,45').length).toBeGreaterThan(0);
    expect(screen.getAllByText('R$ 74,07').length).toBeGreaterThan(0);
    expect(screen.getByText('R$ 49,38')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('Receita do AdSense (R$)')).toHaveValue('123,45'));
  });

  it('salvar converte reais para centavos inteiros ("1.234,56" e "12.50") e recusa texto', async () => {
    (api.getRoyaltyReport as any).mockResolvedValue({ ...base, adsense: { informada: false, receitaCents: 0, authorShare: 0.6, autorCents: 0, plataformaCents: 0, naoRateadoCents: 0, porCanal: [] } });
    (api.setAdsenseRevenue as any).mockResolvedValue({});
    render(<RoyaltiesPanel />);
    await screen.findByLabelText('Receita do AdSense (R$)');
    // Digita e salva de novo até valer: o efeito que carrega o valor do relatório
    // pode rodar DEPOIS de o campo aparecer e apagar o que foi digitado (falhou
    // assim no CI), e salvar recarrega o relatório (o campo pode ser trocado).
    // Por isso campo e botão são buscados de novo a cada tentativa.
    const digitarESalvar = (valor: string) => {
      fireEvent.change(screen.getByLabelText('Receita do AdSense (R$)'), { target: { value: valor } });
      fireEvent.click(screen.getAllByText('Salvar')[0]);
    };

    await waitFor(() => {
      digitarESalvar('1.234,56');
      expect(api.setAdsenseRevenue).toHaveBeenLastCalledWith(expect.stringMatching(/^\d{4}-\d{2}$/), 123456);
    });

    await waitFor(() => {
      digitarESalvar('12.50');
      expect(api.setAdsenseRevenue).toHaveBeenLastCalledWith(expect.any(String), 1250);
    });

    (api.setAdsenseRevenue as any).mockClear();
    await waitFor(() => {
      digitarESalvar('abc');
      expect(screen.getByText(/Informe um valor em reais/)).toBeInTheDocument();
    });
    expect(api.setAdsenseRevenue).not.toHaveBeenCalled();
  });
});
