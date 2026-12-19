/**
 * Anúncio que abre obra ou capítulo da Lorflux (projeto 805968 da 99, opção 2):
 * o seletor do botão "+" no cadastro e o clique no anúncio.
 *
 * GARANTE: o "+" ao lado da URL de destino abre a busca das obras; a busca
 * filtra, "Carregar mais" traz a próxima página; escolhida a obra, dá para
 * abrir a obra inteira ou um capítulo (com busca e paginação); o cadastro
 * grava os IDs com o link de fora vazio; a edição mostra o destino salvo e
 * "Tirar" volta ao link de fora; o link de fora continua funcionando; o clique
 * no anúncio de tela cheia e no banner com destino interno NÃO abre aba nova:
 * avisa o App pelo evento, e o de fora abre em outra aba como antes.
 * NÃO GARANTE: o servidor (tests/backend/anuncioDestinoObra.test.js) e a
 * abertura da obra no App (tests/frontend/anuncioDestinoAbrir.test.tsx).
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import '@testing-library/jest-dom';

vi.mock('../../services/api', () => ({
  api: {
    getRandomAd: vi.fn(), getPublicSettings: vi.fn(), trackAdImpression: vi.fn(), trackAdClick: vi.fn(),
    autorizarEnvioVideoAnuncio: vi.fn(), getEstadoVideoAnuncio: vi.fn(), descartarVideoAnuncio: vi.fn(),
    getAdminContent: vi.fn(), getAdminStats: vi.fn(), listChannels: vi.fn(), getAdminAprovacoes: vi.fn(),
    getAdminCuradoria: vi.fn(), getAds: vi.fn(), createAd: vi.fn(), updateAd: vi.fn(), getAdsReport: vi.fn(),
    buscarObrasDoAnuncio: vi.fn(), capitulosDaObraDoAnuncio: vi.fn(),
  },
}));
vi.mock('../../utils/consent', async (orig) => ({ ...(await orig<any>()), hasAdConsent: vi.fn(() => false), loadAdSense: vi.fn() }));
vi.mock('../../utils/envioVideoTus', async (orig) => ({ ...(await orig<any>()), enviarVideoTus: vi.fn() }));
vi.mock('../../utils/medidasDoVideo', () => ({ lerMedidasDoVideo: vi.fn() }));

import { api } from '../../services/api';
import AdminDashboard from '../../components/Admin/AdminDashboard';
import AdComponent from '../../components/AdComponent';
import Ads from '../../components/Ads';
import { ViewMode } from '../../types';
import { EVENTO_DESTINO_ANUNCIO, destinoInterno, anuncioClicavel } from '../../utils/destinoAnuncio';

const OBRA = { _id: 'obra-1', title: 'Lua Vermelha', cover_image: null, content_type: 'hiqua', isPublished: true };
const cap = (n: number) => ({ _id: `cap-${n}`, title: `Título ${n}`, episode_number: n, publicado: true });

let eventos: any[] = [];
const ouvir = (e: Event) => eventos.push((e as CustomEvent).detail);

beforeEach(() => {
  vi.clearAllMocks();
  eventos = [];
  window.addEventListener(EVENTO_DESTINO_ANUNCIO, ouvir);
  vi.mocked(api.getAdminContent).mockResolvedValue({ series: [] } as any);
  vi.mocked(api.getAdminStats).mockResolvedValue({} as any);
  vi.mocked(api.listChannels).mockResolvedValue([] as any);
  vi.mocked(api.getAdminAprovacoes).mockResolvedValue({ itens: [] } as any);
  vi.mocked(api.getAdminCuradoria).mockResolvedValue({ casos: [], total: 0, graves: 0 } as any);
  vi.mocked(api.getAdsReport).mockResolvedValue({ terceiros: { impressions: 0, clicks: 0, ctr: 0, anuncios: [] }, promocao: { impressions: 0, clicks: 0, ctr: 0, anuncios: [] } } as any);
  vi.mocked(api.createAd).mockImplementation(async (d: any) => ({ _id: 'novo', isActive: true, ...d }));
  vi.mocked(api.updateAd).mockImplementation(async (_id: any, d: any) => ({ _id, isActive: true, ...d }));
  vi.mocked(api.getPublicSettings).mockResolvedValue({} as any);
  vi.mocked(api.buscarObrasDoAnuncio).mockImplementation(async (q: string, pagina = 1) => {
    if (q === 'lua') return { itens: [OBRA], pagina: 1, temMais: false } as any;
    if (pagina === 1) return { itens: [OBRA], pagina: 1, temMais: true } as any;
    return { itens: [{ ...OBRA, _id: 'obra-2', title: 'Segunda Página', isPublished: false }], pagina: 2, temMais: false } as any;
  });
  vi.mocked(api.capitulosDaObraDoAnuncio).mockImplementation(async (_o: string, q: string, pagina = 1) => {
    if (q === '25') return { itens: [cap(25)], pagina: 1, total: 1, temMais: false } as any;
    if (pagina === 1) return { itens: Array.from({ length: 20 }, (_, i) => cap(i + 1)), pagina: 1, total: 25, temMais: true } as any;
    return { itens: [21, 22, 23, 24, 25].map(cap), pagina: 2, total: 25, temMais: false } as any;
  });
});
afterEach(() => { window.removeEventListener(EVENTO_DESTINO_ANUNCIO, ouvir); cleanup(); vi.restoreAllMocks(); });

describe('destino do anúncio vindo do servidor', () => {
  it('aceita só os três tipos, com os IDs que cada um precisa', () => {
    expect(destinoInterno({ destino: { tipo: 'capitulo', seriesId: 's', contentType: 'vcine', episodeId: 'e' } })).not.toBeNull();
    expect(destinoInterno({ destino: { tipo: 'catalogo' } })).toEqual({ tipo: 'catalogo' });
    expect(destinoInterno({ destino: { tipo: 'capitulo', seriesId: 's', contentType: 'vcine' } })).toBeNull();
    expect(destinoInterno({ destino: { tipo: 'obra' } })).toBeNull();
    expect(destinoInterno({ destino: { tipo: 'url', seriesId: 's' } })).toBeNull();
    expect(anuncioClicavel({ link_url: 'https://fora.test' })).toBe(true);
    expect(anuncioClicavel({})).toBe(false);
  });
});

describe('cadastro: o "+" da URL de destino', () => {
  const abrirNovo = async () => {
    vi.mocked(api.getAds).mockResolvedValue([]);
    render(<AdminDashboard onLogout={() => {}} currentSubView={ViewMode.ADMIN_ADS} setSubView={() => {}} />);
    await waitFor(() => expect(api.getAds).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: /Novo Anúncio/ }));
    fireEvent.change(screen.getByText('Título *').parentElement!.querySelector('input')!, { target: { value: 'Lançamento' } });
    fireEvent.change(screen.getByPlaceholderText('Ou cole uma URL de imagem...'), { target: { value: 'https://x.test/b.jpg' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Banner de Feed' }));
  };
  const seletor = () => screen.getByRole('dialog', { name: 'Escolher obra da Lorflux' });

  it('busca a obra, pagina, escolhe um capítulo da 2ª página e grava os IDs com o link vazio', async () => {
    await abrirNovo();
    fireEvent.change(screen.getByLabelText('URL de Destino (link)'), { target: { value: 'https://antigo.test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Escolher obra ou capítulo da Lorflux' }));
    await within(seletor()).findByText('Lua Vermelha');
    // Carregar mais traz a próxima página das obras, sem perder a primeira.
    fireEvent.click(within(seletor()).getByRole('button', { name: 'Carregar mais' }));
    expect(await within(seletor()).findByText('Segunda Página')).toBeInTheDocument();
    expect(within(seletor()).getByText(/não publicada/)).toBeInTheDocument();
    // A busca filtra.
    fireEvent.change(within(seletor()).getByLabelText('Buscar obra'), { target: { value: 'lua' } });
    await waitFor(() => expect(api.buscarObrasDoAnuncio).toHaveBeenLastCalledWith('lua', 1));
    await waitFor(() => expect(within(seletor()).queryByText('Segunda Página')).not.toBeInTheDocument());
    fireEvent.click(within(seletor()).getByTestId('destino-obra-obra-1'));
    expect(await within(seletor()).findByText('Capítulo 1: Título 1')).toBeInTheDocument();
    expect(within(seletor()).getByText(/25 no total/)).toBeInTheDocument();
    fireEvent.click(within(seletor()).getByRole('button', { name: 'Carregar mais' }));
    fireEvent.click(await within(seletor()).findByTestId('destino-capitulo-cap-23'));

    expect(screen.queryByRole('dialog', { name: 'Escolher obra da Lorflux' })).not.toBeInTheDocument();
    expect(screen.getByTestId('anuncio-destino-escolhido')).toHaveTextContent('Lua Vermelha · Capítulo 23: Título 23');
    fireEvent.click(screen.getByRole('button', { name: 'CRIAR ANÚNCIO' }));
    await waitFor(() => expect(api.createAd).toHaveBeenCalled());
    expect(vi.mocked(api.createAd).mock.calls[0][0]).toMatchObject({ obra_id: 'obra-1', capitulo_id: 'cap-23', link_url: '' });
    expect(vi.mocked(api.createAd).mock.calls[0][0]).not.toHaveProperty('destino');
  });

  it('obra inteira; a busca de capítulo por número; trocar de obra não mostra capítulos da anterior', async () => {
    await abrirNovo();
    fireEvent.click(screen.getByRole('button', { name: 'Escolher obra ou capítulo da Lorflux' }));
    fireEvent.click(await within(seletor()).findByTestId('destino-obra-obra-1'));
    fireEvent.change(within(seletor()).getByLabelText('Buscar capítulo'), { target: { value: '25' } });
    await waitFor(() => expect(api.capitulosDaObraDoAnuncio).toHaveBeenLastCalledWith('obra-1', '25', 1));
    expect(await within(seletor()).findByTestId('destino-capitulo-cap-25')).toBeInTheDocument();
    fireEvent.click(within(seletor()).getByRole('button', { name: 'Voltar para as obras' }));
    expect(within(seletor()).queryByTestId('destino-capitulo-cap-25')).not.toBeInTheDocument();
    fireEvent.click(await within(seletor()).findByTestId('destino-obra-obra-1'));
    expect(within(seletor()).getByLabelText('Buscar capítulo')).toHaveValue('');
    fireEvent.click(within(seletor()).getByTestId('destino-obra-inteira'));
    expect(screen.getByTestId('anuncio-destino-escolhido')).toHaveTextContent('Lua Vermelha · obra inteira');
    fireEvent.click(screen.getByRole('button', { name: 'CRIAR ANÚNCIO' }));
    await waitFor(() => expect(api.createAd).toHaveBeenCalled());
    expect(vi.mocked(api.createAd).mock.calls[0][0]).toMatchObject({ obra_id: 'obra-1', capitulo_id: null, link_url: '' });
  });

  it('o link de fora continua igual: sem obra, grava o link e manda obra_id null', async () => {
    await abrirNovo();
    fireEvent.change(screen.getByLabelText('URL de Destino (link)'), { target: { value: 'https://fora.test' } });
    fireEvent.click(screen.getByRole('button', { name: 'CRIAR ANÚNCIO' }));
    await waitFor(() => expect(api.createAd).toHaveBeenCalled());
    expect(vi.mocked(api.createAd).mock.calls[0][0]).toMatchObject({ link_url: 'https://fora.test', obra_id: null, capitulo_id: null });
  });

  it('edição mostra o destino salvo, avisa o capítulo apagado, e "Tirar" volta para o link de fora', async () => {
    const salvo = {
      _id: 'ad-1', title: 'Promo', image_url: 'https://x.test/b.jpg', formato: 'banner', isActive: true, tipo: 'promocao',
      obra_id: 'obra-1', capitulo_id: 'cap-9', link_url: '',
      destino_rotulo: { obra: 'Lua Vermelha', obraPublicada: true, capitulo: null },
    };
    vi.mocked(api.getAds).mockResolvedValue([salvo]);
    render(<AdminDashboard onLogout={() => {}} currentSubView={ViewMode.ADMIN_ADS} setSubView={() => {}} />);
    expect(await screen.findByTestId('anuncio-abre-ad-1')).toHaveTextContent('Lua Vermelha');
    fireEvent.click(screen.getByTitle('Editar'));
    // O capítulo apagado continua guardado (o site já abre a obra); o aviso diz isso.
    expect(screen.getByTestId('anuncio-destino-escolhido')).toHaveTextContent('Lua Vermelha · Capítulo apagado');
    expect(screen.getByText(/capítulo escolhido foi apagado/)).toBeInTheDocument();
    fireEvent.click(within(screen.getByTestId('anuncio-destino-escolhido')).getByRole('button', { name: 'Tirar' }));
    fireEvent.change(screen.getByLabelText('URL de Destino (link)'), { target: { value: 'https://fora.test' } });
    fireEvent.click(screen.getByRole('button', { name: 'SALVAR ALTERAÇÕES' }));
    await waitFor(() => expect(api.updateAd).toHaveBeenCalled());
    expect(vi.mocked(api.updateAd).mock.calls[0][1]).toMatchObject({ obra_id: null, capitulo_id: null, link_url: 'https://fora.test' });
  });
});

describe('revisão de 19/12: a edição não perde o capítulo', () => {
  const SALVO = {
    _id: 'ad-7', title: 'Promo', image_url: 'https://x.test/b.jpg', formato: 'banner', isActive: true, tipo: 'promocao',
    obra_id: 'obra-1', capitulo_id: 'cap-4', link_url: '',
    destino_rotulo: { obra: 'Lua Vermelha', obraPublicada: true, capitulo: { title: 'Título 4', episode_number: 4, publicado: true } },
  };
  const montar = async (ads: any[]) => {
    vi.mocked(api.getAds).mockResolvedValue(ads);
    render(<AdminDashboard onLogout={() => {}} currentSubView={ViewMode.ADMIN_ADS} setSubView={() => {}} />);
    await screen.findByTestId(`anuncio-abre-${ads[0]._id}`);
  };

  it('desligar e ligar (resposta sem rótulo) e depois editar: sem aviso falso, o capítulo vai junto ao salvar', async () => {
    // A resposta do PUT sem o rótulo (como era antes): a tela não pode perder o destino.
    vi.mocked(api.updateAd).mockImplementation(async (_id: any, d: any) => {
      const { destino_rotulo: _r, ...cru } = SALVO;
      return { ...cru, ...d };
    });
    await montar([SALVO]);
    fireEvent.click(screen.getByTitle('Desativar'));
    await waitFor(() => expect(screen.getByTitle('Ativar')).toBeInTheDocument());
    expect(screen.getByTestId('anuncio-abre-ad-7')).toHaveTextContent('Lua Vermelha · Cap. 4');
    fireEvent.click(screen.getByTitle('Editar'));
    expect(screen.getByTestId('anuncio-destino-escolhido')).toHaveTextContent('Lua Vermelha · Capítulo 4: Título 4');
    expect(screen.queryByText(/foi apagado/)).not.toBeInTheDocument();
    vi.mocked(api.updateAd).mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'SALVAR ALTERAÇÕES' }));
    await waitFor(() => expect(api.updateAd).toHaveBeenCalled());
    expect(vi.mocked(api.updateAd).mock.calls[0][1]).toMatchObject({ obra_id: 'obra-1', capitulo_id: 'cap-4' });
  });

  it('anúncio sem rótulo nenhum ainda guarda o capítulo salvo', async () => {
    const { destino_rotulo: _r, ...semRotulo } = SALVO;
    vi.mocked(api.getAds).mockResolvedValue([semRotulo]);
    render(<AdminDashboard onLogout={() => {}} currentSubView={ViewMode.ADMIN_ADS} setSubView={() => {}} />);
    fireEvent.click(await screen.findByTitle('Editar'));
    expect(screen.queryByText(/foi apagado/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'SALVAR ALTERAÇÕES' }));
    await waitFor(() => expect(api.updateAd).toHaveBeenCalled());
    expect(vi.mocked(api.updateAd).mock.calls[0][1]).toMatchObject({ obra_id: 'obra-1', capitulo_id: 'cap-4' });
  });

  it('obra apagada: a edição avisa e pede outra obra ou tirar', async () => {
    await montar([{ ...SALVO, destino_rotulo: { obra: null, obraPublicada: false, capitulo: null } }]);
    expect(screen.getByTestId('anuncio-abre-ad-7')).toHaveTextContent('Obra apagada');
    fireEvent.click(screen.getByTitle('Editar'));
    expect(screen.getByTestId('anuncio-destino-escolhido')).toHaveTextContent('Obra apagada');
    expect(screen.getByText(/obra deste anúncio foi apagada/)).toBeInTheDocument();
    expect(screen.queryByText(/capítulo escolhido foi apagado/)).not.toBeInTheDocument();
  });
});

describe('clique no anúncio', () => {
  const DESTINO = { tipo: 'capitulo', seriesId: 'obra-1', contentType: 'vcine', episodeId: 'cap-3' };

  it('tela cheia com destino interno: conta o clique, fecha o pulável e avisa o App, sem aba nova', async () => {
    const abrirAba = vi.spyOn(window, 'open').mockImplementation(() => null);
    const onFinish = vi.fn();
    vi.mocked(api.getRandomAd).mockResolvedValue({ _id: 'a1', title: 'Lançamento', image_url: 'https://x.test/a.png', destino: DESTINO } as any);
    render(<AdComponent onFinish={onFinish} />);
    fireEvent.click(await screen.findByAltText('Lançamento'));
    expect(api.trackAdClick).toHaveBeenCalledWith('a1');
    expect(onFinish).toHaveBeenCalled();
    expect(eventos).toEqual([DESTINO]);
    expect(abrirAba).not.toHaveBeenCalled();
  });

  it('tela cheia de fora: abre o link em outra aba, como antes', async () => {
    const abrirAba = vi.spyOn(window, 'open').mockImplementation(() => null);
    vi.mocked(api.getRandomAd).mockResolvedValue({ _id: 'a2', title: 'Marca', image_url: 'https://x.test/a.png', link_url: 'https://fora.test' } as any);
    render(<AdComponent onFinish={vi.fn()} />);
    fireEvent.click(await screen.findByAltText('Marca'));
    expect(abrirAba).toHaveBeenCalledWith('https://fora.test', '_blank', 'noopener,noreferrer');
    expect(eventos).toEqual([]);
  });

  it('banner com destino interno: sem href, o clique avisa o App; o de fora mantém o link', async () => {
    vi.mocked(api.getRandomAd).mockResolvedValue({ _id: 'b1', title: 'Obra nova', image_url: 'https://x.test/b.png', destino: { tipo: 'obra', seriesId: 'obra-1', contentType: 'hiqua' } } as any);
    const { unmount } = render(<Ads />);
    const banner = await screen.findByTestId('anuncio-banner');
    expect(banner).not.toHaveAttribute('href');
    fireEvent.click(banner);
    expect(api.trackAdClick).toHaveBeenCalledWith('b1');
    expect(eventos).toEqual([{ tipo: 'obra', seriesId: 'obra-1', contentType: 'hiqua' }]);
    unmount();

    vi.mocked(api.getRandomAd).mockResolvedValue({ _id: 'b2', title: 'Fora', image_url: 'https://x.test/b.png', link_url: 'https://fora.test' } as any);
    render(<Ads />);
    expect(await screen.findByTestId('anuncio-banner')).toHaveAttribute('href', 'https://fora.test');
  });
});
