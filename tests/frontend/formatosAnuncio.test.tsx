/**
 * Formatos dos anúncios (projeto 805228 da 99, opção 2), no site e no cadastro.
 *
 * GARANTE: o feed só recebe banner e o pulável só tela cheia (o antigo sem
 * formato segue nos dois); as medidas do cliente passam e a trocada avisa; o
 * cadastro exige o formato, mostra a medida e a prévia no quadro certo, avisa
 * sem travar, e o banner não leva vídeo; a lista mostra o formato.
 * NÃO GARANTE: o servidor (tests/backend/formatosAnuncio.test.js) e o desenho
 * na tela (jsdom não desenha).
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom';

vi.mock('../../services/api', () => ({
  api: {
    autorizarEnvioVideoAnuncio: vi.fn(), getEstadoVideoAnuncio: vi.fn(), descartarVideoAnuncio: vi.fn(),
    getAdminContent: vi.fn(), getAdminStats: vi.fn(), listChannels: vi.fn(), getAdminAprovacoes: vi.fn(),
    getAdminCuradoria: vi.fn(), getAds: vi.fn(), createAd: vi.fn(), updateAd: vi.fn(), getAdsReport: vi.fn(),
  },
}));
vi.mock('../../utils/envioVideoTus', async (orig) => ({ ...(await orig<any>()), enviarVideoTus: vi.fn() }));
vi.mock('../../utils/medidasDoVideo', () => ({ lerMedidasDoVideo: vi.fn() }));

import { api } from '../../services/api';
import AdminDashboard from '../../components/Admin/AdminDashboard';
import { ViewMode } from '../../types';
import { cabeNoLugar } from '../../utils/escolherAnuncio';
import { proporcaoServe, avisoDeProporcao, classificarFormato } from '../../shared/formatosAnuncio.mjs';

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.getAdminContent).mockResolvedValue({ series: [] } as any);
  vi.mocked(api.getAdminStats).mockResolvedValue({} as any);
  vi.mocked(api.listChannels).mockResolvedValue([] as any);
  vi.mocked(api.getAdminAprovacoes).mockResolvedValue({ itens: [] } as any);
  vi.mocked(api.getAdminCuradoria).mockResolvedValue({ casos: [], total: 0, graves: 0 } as any);
  vi.mocked(api.getAdsReport).mockResolvedValue({ terceiros: { impressions: 0, clicks: 0, ctr: 0, anuncios: [] }, promocao: { impressions: 0, clicks: 0, ctr: 0, anuncios: [] } } as any);
  vi.mocked(api.createAd).mockImplementation(async (d: any) => ({ _id: 'novo', isActive: true, ...d }));
  vi.mocked(api.updateAd).mockImplementation(async (_id: any, d: any) => ({ _id, isActive: true, ...d }));
  vi.mocked(api.descartarVideoAnuncio).mockResolvedValue({} as any);
});
afterEach(cleanup);

describe('cada anúncio só no seu lugar', () => {
  const IMG = { image_url: 'https://x.test/a.jpg' };
  it('getRandomAd: o feed só sorteia banner e o pulável só tela cheia, mesmo com um único anúncio do outro formato', async () => {
    const real = await vi.importActual<any>('../../services/api');
    let ads: any[] = [{ _id: 'b', formato: 'banner', ...IMG }, { _id: 't', formato: 'tela_cheia', ...IMG }];
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ads })));
    try {
      for (let i = 0; i < 20; i++) {
        expect((await real.api.getRandomAd('banner'))._id).toBe('b');
        expect((await real.api.getRandomAd('tela_cheia'))._id).toBe('t');
      }
      ads = [{ _id: 't', formato: 'tela_cheia', ...IMG }];
      expect(await real.api.getRandomAd('banner')).toBeNull();
      ads = [{ _id: 'b', formato: 'banner', ...IMG }];
      expect(await real.api.getRandomAd('tela_cheia')).toBeNull();
      // Terceiro de outro formato não tira a vez da promoção do formato certo.
      ads = [{ _id: 'b', formato: 'banner', tipo: 'terceiro', ...IMG }, { _id: 'p', formato: 'tela_cheia', tipo: 'promocao', ...IMG }];
      expect((await real.api.getRandomAd('tela_cheia'))._id).toBe('p');
    } finally { vi.unstubAllGlobals(); }
  });

  it('antigo ainda sem formato aparece nos dois, como antes', () => {
    expect(cabeNoLugar(IMG, 'banner')).toBe(true);
    expect(cabeNoLugar({ ...IMG, formato: null }, 'tela_cheia')).toBe(true);
  });
});

describe('proporção', () => {
  it('as medidas combinadas e as do cliente passam no seu formato e não no outro', () => {
    for (const [largura, altura] of [[401, 228], [800, 458], [1280, 720]]) {
      expect(proporcaoServe({ largura, altura }, 'banner')).toBe(true);
      expect(proporcaoServe({ largura, altura }, 'tela_cheia')).toBe(false);
    }
    for (const [largura, altura] of [[800, 1280], [720, 1280], [1080, 1920]]) {
      expect(proporcaoServe({ largura, altura }, 'tela_cheia')).toBe(true);
      expect(proporcaoServe({ largura, altura }, 'banner')).toBe(false);
    }
    for (const [largura, altura] of [[1000, 1000], [1600, 300], [1080, 2400]]) {
      expect(proporcaoServe({ largura, altura }, 'banner')).toBe(false);
      expect(proporcaoServe({ largura, altura }, 'tela_cheia')).toBe(false);
    }
    expect(avisoDeProporcao({ largura: null, altura: null }, 'banner')).toBeNull();
  });

  it('classifica: vídeo e vertical = tela cheia, horizontal = banner, sem medida = não sabe', () => {
    expect(classificarFormato({ temVideo: true, largura: 800, altura: 458 })).toBe('tela_cheia');
    expect(classificarFormato({ largura: 800, altura: 1280 })).toBe('tela_cheia');
    expect(classificarFormato({ largura: 800, altura: 458 })).toBe('banner');
    expect(classificarFormato({})).toBeNull();
  });
});

describe('cadastro no Painel Admin', () => {
  const abrir = async (ads: any[] = []) => {
    vi.mocked(api.getAds).mockResolvedValue(ads);
    render(<AdminDashboard onLogout={() => {}} currentSubView={ViewMode.ADMIN_ADS} setSubView={() => {}} />);
    await waitFor(() => expect(api.getAds).toHaveBeenCalled());
  };
  const radio = (nome: string) => screen.getByRole('radio', { name: nome });
  const imagem = (url: string) => fireEvent.change(screen.getByPlaceholderText('Ou cole uma URL de imagem...'), { target: { value: url } });
  const carregar = (w: number, h: number) => {
    const img = screen.getByAltText('Prévia do anúncio');
    Object.defineProperty(img, 'naturalWidth', { value: w, configurable: true });
    Object.defineProperty(img, 'naturalHeight', { value: h, configurable: true });
    fireEvent.load(img);
  };

  it('sem formato não salva; mostra as medidas; a prévia segue o formato; avisa a proporção errada e deixa salvar', async () => {
    await abrir();
    fireEvent.click(screen.getByRole('button', { name: /Novo Anúncio/ }));
    fireEvent.change(screen.getByText('Título *').parentElement!.querySelector('input')!, { target: { value: 'Meu banner' } });
    imagem('https://x.test/vertical.jpg');
    const criar = screen.getByRole('button', { name: 'CRIAR ANÚNCIO' });
    expect(criar).toBeDisabled();
    expect(screen.getByText('401x228 (16:9)')).toBeInTheDocument();
    expect(screen.getByText('800x1280 ou vídeo 9:16')).toBeInTheDocument();

    fireEvent.click(radio('Banner de Feed'));
    expect(criar).toBeEnabled();
    expect(screen.getByTestId('anuncio-previa')).toHaveAttribute('data-formato', 'banner');
    carregar(800, 1280);
    expect(screen.getByTestId('anuncio-aviso-proporcao')).toHaveTextContent('A imagem tem 800x1280');
    expect(screen.getByTestId('anuncio-aviso-proporcao')).toHaveTextContent('escolha o formato Tela Cheia');
    expect(criar).toBeEnabled();
    expect(screen.queryByTestId('anuncio-video-envio')).not.toBeInTheDocument();

    // No outro formato, a mesma imagem serve.
    fireEvent.click(radio('Tela Cheia'));
    carregar(800, 1280);
    expect(screen.getByTestId('anuncio-previa')).toHaveAttribute('data-formato', 'tela_cheia');
    expect(screen.queryByTestId('anuncio-aviso-proporcao')).not.toBeInTheDocument();
    expect(screen.getByTestId('anuncio-video-envio')).toBeInTheDocument();

    // Outra imagem: mede de novo.
    imagem('https://x.test/banner.jpg');
    carregar(401, 228);
    expect(screen.getByTestId('anuncio-aviso-proporcao')).toHaveTextContent('401x228');
    fireEvent.click(radio('Banner de Feed'));
    fireEvent.click(criar);
    await waitFor(() => expect(api.createAd).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createAd).mock.calls[0][0]).toMatchObject({ formato: 'banner', video_id: null, video_url: '' });
  });

  it('anúncio com vídeo salvo: passar para banner avisa e salva sem vídeo; voltar para Tela Cheia mantém o vídeo', async () => {
    const ad = { _id: 'a1', title: 'Com vídeo', formato: 'tela_cheia', image_url: 'https://x.test/a.jpg', video_id: 'vid-1', isActive: true, video: { videoId: 'vid-1', estado: 'pronto', pronto: true, motivo: null, duracao: 8, largura: 720, altura: 1280, video_url: null, capa_url: null } };
    await abrir([ad]);
    fireEvent.click(await screen.findByTitle('Editar'));
    expect(radio('Tela Cheia')).toBeChecked();
    fireEvent.click(radio('Banner de Feed'));
    expect(screen.getByTestId('anuncio-banner-tira-video')).toBeInTheDocument();
    fireEvent.click(radio('Tela Cheia'));
    expect(screen.getByTestId('anuncio-video-pronto')).toBeInTheDocument();
    // O vídeo salvo não é descartado antes de salvar.
    expect(api.descartarVideoAnuncio).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'SALVAR ALTERAÇÕES' }));
    await waitFor(() => expect(api.updateAd).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.updateAd).mock.calls[0][1]).toMatchObject({ formato: 'tela_cheia', video_id: 'vid-1' });
  });

  it('salvar como banner tira o vídeo salvo e o endereço antigo', async () => {
    await abrir([{ _id: 'a2', title: 'Endereço', formato: 'tela_cheia', image_url: 'https://x.test/a.jpg', video_url: 'https://x.test/v.mp4', isActive: true }]);
    fireEvent.click(await screen.findByTitle('Editar'));
    fireEvent.click(radio('Banner de Feed'));
    fireEvent.click(screen.getByRole('button', { name: 'SALVAR ALTERAÇÕES' }));
    await waitFor(() => expect(api.updateAd).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.updateAd).mock.calls[0][1]).toMatchObject({ formato: 'banner', video_id: null, video_url: '' });
  });

  it('a lista mostra o formato de cada anúncio, e quem ficou sem', async () => {
    await abrir([
      { _id: 'b', title: 'B', formato: 'banner', image_url: 'https://x.test/b.jpg', isActive: true },
      { _id: 't', title: 'T', formato: 'tela_cheia', image_url: 'https://x.test/t.jpg', isActive: true },
      { _id: 's', title: 'S', image_url: 'https://x.test/s.jpg', isActive: true },
    ]);
    expect(await screen.findByTestId('anuncio-selo-formato-b')).toHaveTextContent('Banner de Feed');
    expect(screen.getByTestId('anuncio-selo-formato-t')).toHaveTextContent('Tela Cheia');
    expect(screen.getByTestId('anuncio-selo-formato-s')).toHaveTextContent('Sem formato');
  });
});
