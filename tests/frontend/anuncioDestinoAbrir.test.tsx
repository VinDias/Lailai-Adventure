/**
 * Anúncio que abre obra ou capítulo da Lorflux (projeto 805968 da 99): o que
 * acontece DEPOIS do clique, dentro do app.
 *
 * GARANTE: o App recebe o evento do clique, vai para a aba da obra e a abre;
 * "catalogo" (obra fora do ar) volta ao catálogo inicial; a aba abre direto o
 * capítulo pedido; capítulo que não abre cai na obra; obra que não está na
 * lista recomendada da aba é buscada pelo ID (antes o foco ficava esperando
 * em silêncio).
 * NÃO GARANTE: o seletor e o clique (tests/frontend/anuncioDestinoObra.test.tsx);
 * a regra de capítulo pago (é a mesma de sempre, testada no leitor e no player).
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup, act } from '@testing-library/react';
import '@testing-library/jest-dom';

vi.mock('../../services/api', () => ({
  api: {
    setStatusCallback: vi.fn(), setAuthExpiredCallback: vi.fn(), bootstrapSession: vi.fn(), setToken: vi.fn(),
    setRefreshToken: vi.fn(), logout: vi.fn(), getMeuEstudio: vi.fn(), getSuperReaderMe: vi.fn(), getParental: vi.fn(),
    getPrecosPremium: vi.fn(), getRecommendations: vi.fn(), getSeries: vi.fn(), getContinueList: vi.fn(),
    getPublicSettings: vi.fn(), getRandomAd: vi.fn(), trackAdImpression: vi.fn(), trackAdClick: vi.fn(),
    getSeriesContent: vi.fn(), getEpisodesBySeries: vi.fn(), getSeriesById: vi.fn(), getChannel: vi.fn(),
    getFavorites: vi.fn(), getSeriesVote: vi.fn(), getSuperReaderMin: vi.fn(), getMinhaSinalizacao: vi.fn(),
  },
}));
vi.mock('../../utils/claimProgress', () => ({ migrarProgressoDoVisitante: vi.fn() }));
vi.mock('../../components/Onboarding', () => ({ default: () => null, hasSeenOnboarding: vi.fn(() => true) }));
vi.mock('../../components/Ads', () => ({ default: () => null }));

import { api } from '../../services/api';
import App from '../../App';
import VFilm from '../../components/VFilm';
import HiQua from '../../components/HiQua';
import HQCine from '../../components/HQCine';
import { abrirDestinoDoAnuncio } from '../../utils/destinoAnuncio';

const obra = (o: any = {}) => ({ _id: 'obra-1', title: 'Lua Vermelha', genre: 'Drama', description: 'D', cover_image: '', content_type: 'vcine', isPremium: false, isPublished: true, ...o });
const EP = { _id: 'cap-3', title: 'Capítulo três', episode_number: 3, description: '' };
const OUTRA = obra({ _id: 'outra', title: 'Outra Obra' });

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  localStorage.setItem('lorflux_onboarded', '1');
  vi.mocked(api.getContinueList).mockResolvedValue([] as any);
  vi.mocked(api.getPublicSettings).mockResolvedValue({} as any);
  vi.mocked(api.getRandomAd).mockResolvedValue(null as any);
  vi.mocked(api.getSeries).mockResolvedValue([] as any);
  vi.mocked(api.getFavorites).mockResolvedValue([] as any);
  vi.mocked(api.getSeriesVote).mockResolvedValue({ myVote: null, likes: 0 } as any);
  vi.mocked(api.getSuperReaderMin).mockResolvedValue({ minCents: 500 } as any);
  vi.mocked(api.getMinhaSinalizacao).mockResolvedValue({ jaSinalizada: false } as any);
  vi.mocked(api.getSeriesContent).mockResolvedValue({ seasons: [], episodes: [EP] } as any);
  vi.mocked(api.getEpisodesBySeries).mockResolvedValue([EP] as any);
  vi.mocked(api.getSeriesById).mockImplementation(async (id: any) => obra({ _id: id }));
});
afterEach(cleanup);

describe('a aba abre o que o anúncio pediu', () => {
  it('VERTICALSHOW: obra + capítulo abre direto o capítulo', async () => {
    vi.mocked(api.getRecommendations).mockResolvedValue([obra()] as any);
    const onOpen = vi.fn();
    const consumido = vi.fn();
    render(<VFilm user={null} onOpen={onOpen} focusSeriesId="obra-1" focusEpisodeId="cap-3" onFocusConsumed={consumido} />);
    await waitFor(() => expect(onOpen).toHaveBeenCalled());
    expect(onOpen.mock.calls[0][0]._id).toBe('cap-3');
    expect(onOpen.mock.calls[0][1]._id).toBe('obra-1');
    expect(consumido).toHaveBeenCalled();
  });

  it('CINECOMICS: o capítulo também abre (lista de episódios própria da aba)', async () => {
    vi.mocked(api.getRecommendations).mockResolvedValue([obra({ content_type: 'hqcine' })] as any);
    vi.mocked(api.getSeriesById).mockResolvedValue(obra({ content_type: 'hqcine' }) as any);
    const onOpen = vi.fn();
    render(<HQCine user={null} onOpen={onOpen} focusSeriesId="obra-1" focusEpisodeId="cap-3" onFocusConsumed={vi.fn()} />);
    await waitFor(() => expect(onOpen).toHaveBeenCalled());
    expect(onOpen.mock.calls[0][0]._id).toBe('cap-3');
  });

  it('capítulo que não abre mais cai na obra', async () => {
    vi.mocked(api.getRecommendations).mockResolvedValue([obra()] as any);
    vi.mocked(api.getSeriesContent).mockResolvedValue({ seasons: [], episodes: [] } as any);
    const onOpen = vi.fn();
    render(<VFilm user={null} onOpen={onOpen} focusSeriesId="obra-1" focusEpisodeId="cap-3" onFocusConsumed={vi.fn()} />);
    expect(await screen.findByRole('heading', { name: 'Lua Vermelha', level: 2 })).toBeInTheDocument();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('obra fora da lista recomendada da aba é buscada pelo ID e abre', async () => {
    vi.mocked(api.getRecommendations).mockResolvedValue([obra({ _id: 'x', title: 'Recomendada', content_type: 'hiqua' })] as any);
    vi.mocked(api.getSeriesById).mockResolvedValue(obra({ content_type: 'hiqua' }) as any);
    const consumido = vi.fn();
    render(<HiQua user={null} onOpen={vi.fn()} focusSeriesId="obra-1" onFocusConsumed={consumido} />);
    expect(await screen.findByRole('heading', { name: 'Lua Vermelha', level: 2 })).toBeInTheDocument();
    expect(api.getSeriesById).toHaveBeenCalledWith('obra-1');
    expect(consumido).toHaveBeenCalled();
  });
});

describe('revisão de 19/12: obra que o leitor não pode abrir', () => {
  it('404 (filtro parental, fora do ar) avisa quem chamou, em vez de nada acontecer', async () => {
    vi.mocked(api.getRecommendations).mockResolvedValue([obra({ _id: 'x', title: 'Recomendada' })] as any);
    vi.mocked(api.getSeriesById).mockRejectedValue(Object.assign(new Error('Série não encontrada.'), { status: 404 }));
    const indisponivel = vi.fn();
    render(<VFilm user={null} onOpen={vi.fn()} focusSeriesId="obra-1" onFocusConsumed={vi.fn()} onObraIndisponivel={indisponivel} />);
    await waitFor(() => expect(indisponivel).toHaveBeenCalled());
  });

  it('capítulo e obra que não abrem: também avisa', async () => {
    vi.mocked(api.getRecommendations).mockResolvedValue([obra({ content_type: 'hiqua' })] as any);
    vi.mocked(api.getSeriesById).mockRejectedValue(new Error('404'));
    const indisponivel = vi.fn();
    const onOpen = vi.fn();
    render(<HiQua user={null} onOpen={onOpen} focusSeriesId="obra-1" focusEpisodeId="cap-3" onFocusConsumed={vi.fn()} onObraIndisponivel={indisponivel} />);
    await waitFor(() => expect(indisponivel).toHaveBeenCalled());
    expect(onOpen).not.toHaveBeenCalled();
  });
});

describe('App: o clique no anúncio troca de aba e abre a obra', () => {
  const user = { id: 'u1', email: 'l@x.test', nome: 'Leitor', avatar: '', isPremium: false, role: 'user', provider: 'local', criadoEm: '2026-01-01T00:00:00.000Z', followingChannelIds: [] };
  const abaAtiva = (label: string) => !!screen.getByText(label).closest('button')?.className.includes('text-rose-500');

  beforeEach(() => {
    vi.mocked(api.bootstrapSession).mockResolvedValue(user as any);
    vi.mocked(api.getMeuEstudio).mockRejectedValue(new Error('403'));
    vi.mocked(api.getSuperReaderMe).mockResolvedValue({ superReader: false, contribuicoes: [] } as any);
    vi.mocked(api.getParental).mockResolvedValue({ classificacaoEtaria: 'young', tagsBloqueadas: [], temPin: false, vocabulario: [] } as any);
    vi.mocked(api.getPrecosPremium).mockResolvedValue({ precos: {} } as any);
    vi.mocked(api.getRecommendations).mockImplementation(async (tipo: any) => (tipo === 'vcine' ? [OUTRA, obra()] : []) as any);
  });

  it('obra do VERTICALSHOW: a aba troca e a ficha da obra abre; "catalogo" volta ao início', async () => {
    render(<App />);
    await waitFor(() => expect(abaAtiva('ANICOM')).toBe(true));
    act(() => abrirDestinoDoAnuncio({ tipo: 'obra', seriesId: 'obra-1', contentType: 'vcine' }));
    await waitFor(() => expect(abaAtiva('V-SHOW')).toBe(true));
    expect(await screen.findByRole('heading', { name: 'Lua Vermelha', level: 2 })).toBeInTheDocument();

    act(() => abrirDestinoDoAnuncio({ tipo: 'catalogo' }));
    await waitFor(() => expect(abaAtiva('ANICOM')).toBe(true));
  });

  it('obra que não abre para o leitor: a aba troca e volta ao catálogo inicial', async () => {
    vi.mocked(api.getSeriesById).mockRejectedValue(Object.assign(new Error('Série não encontrada.'), { status: 404 }));
    render(<App />);
    await waitFor(() => expect(abaAtiva('ANICOM')).toBe(true));
    act(() => abrirDestinoDoAnuncio({ tipo: 'obra', seriesId: 'bloqueada', contentType: 'vcine' }));
    await waitFor(() => expect(api.getSeriesById).toHaveBeenCalledWith('bloqueada'));
    await waitFor(() => expect(abaAtiva('ANICOM')).toBe(true));
  });
});
