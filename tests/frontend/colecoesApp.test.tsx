/**
 * Coleções no App (projeto 806283 da 99): o que acontece com o link
 * /colecao/<id> e com os caminhos da Conta, no App real.
 *
 * GARANTE:
 *  - visitante que abre o link vê a COLEÇÃO (não a tela de login), a URL é
 *    limpa, e tocar numa obra o leva à aba dela como visitante; tocar num
 *    capítulo abre o capítulo pelo fluxo normal (o player recebe o capítulo);
 *  - quem já tem sessão abre a coleção do link, inclusive sob StrictMode (a 2ª
 *    restauração de sessão não derruba a coleção para o catálogo);
 *  - o visitante que toca em "Entrar" e faz login volta para a coleção;
 *  - o voltar da coleção leva ao catálogo (ou à tela de entrada, sem conta);
 *  - sem link de coleção, nada muda: login normal cai na aba inicial;
 *  - a Conta tem "Minhas coleções" e abre a lista.
 * NÃO GARANTE: Premium/Bilhete ao abrir (tests/backend/colecoes.test.js prova
 * que o servidor segue barrando; aqui o player e o leitor são os de sempre).
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import '@testing-library/jest-dom';

vi.mock('../../services/api', () => ({
  api: {
    setStatusCallback: vi.fn(), setAuthExpiredCallback: vi.fn(), bootstrapSession: vi.fn(), login: vi.fn(),
    setToken: vi.fn(), setRefreshToken: vi.fn(), logout: vi.fn(), getMeuEstudio: vi.fn(), getSuperReaderMe: vi.fn(),
    getParental: vi.fn(), getPrecosPremium: vi.fn(), getRecommendations: vi.fn(), getSeries: vi.fn(),
    getContinueList: vi.fn(), getPublicSettings: vi.fn(), getRandomAd: vi.fn(), trackAdImpression: vi.fn(),
    trackAdClick: vi.fn(), getSeriesContent: vi.fn(), getEpisodesBySeries: vi.fn(), getSeriesById: vi.fn(),
    getChannel: vi.fn(), getFavorites: vi.fn(), getSeriesVote: vi.fn(), getSuperReaderMin: vi.fn(),
    getMinhaSinalizacao: vi.fn(), getColecao: vi.fn(), minhasColecoes: vi.fn(),
  },
}));
vi.mock('../../utils/claimProgress', () => ({ migrarProgressoDoVisitante: vi.fn() }));
vi.mock('../../components/Onboarding', () => ({ default: () => null, hasSeenOnboarding: vi.fn(() => true) }));
vi.mock('../../components/Ads', () => ({ default: () => null }));
vi.mock('../../components/VerticalPlayer', () => ({ default: ({ video }: any) => <div>PLAYER: {video.titulo}</div> }));

import { api } from '../../services/api';
import App from '../../App';

const ID = '68b1f0a2c9d4e51234567890';
const fakeUser: any = {
  id: 'u1', email: 'leitor@lorflux.com', nome: 'Leitor Teste', avatar: '', isPremium: false, role: 'user',
  provider: 'local', criadoEm: '2026-01-01T00:00:00.000Z', followingChannelIds: [], accessToken: 'a', refreshToken: 'r',
};
const obraV = { _id: 's-v', title: 'Mar Aberto', genre: 'Aventura', description: 'D', cover_image: '', content_type: 'vcine', isPremium: false, isPublished: true };
const EP = { _id: 'ep-9', title: 'A travessia', episode_number: 9, description: '' };

const colecao = {
  _id: ID, title: 'Para ler à noite', description: '', cover_image: '', criador: { nome: 'Vin Dias', avatar: '' }, ehDono: false,
  itens: [
    { _id: 'i1', tipo: 'obra', seriesId: 's-v', contentType: 'vcine', obra: { title: 'Mar Aberto', cover_image: '' }, capitulo: null, pago: false },
    { _id: 'i2', tipo: 'capitulo', seriesId: 's-v', contentType: 'vcine', obra: { title: 'Mar Aberto', cover_image: '' }, capitulo: { _id: 'ep-9', title: 'A travessia', numero: 9, capa: '' }, pago: true },
  ],
};

const abaAtiva = (label: string) => !!screen.getByText(label).closest('button')?.className.includes('text-rose-500');

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  localStorage.setItem('lorflux_onboarded', '1');
  window.history.pushState({}, '', '/');
  vi.mocked(api.bootstrapSession).mockResolvedValue(null);
  vi.mocked(api.getMeuEstudio).mockRejectedValue(new Error('403'));
  vi.mocked(api.getSuperReaderMe).mockResolvedValue({ superReader: false, contribuicoes: [] } as any);
  vi.mocked(api.getParental).mockResolvedValue({ classificacaoEtaria: 'young', tagsBloqueadas: [], temPin: false, vocabulario: [] } as any);
  vi.mocked(api.getPrecosPremium).mockResolvedValue({ precos: {} } as any);
  vi.mocked(api.getRecommendations).mockImplementation(async (tipo: any) => (tipo === 'vcine' ? ([obraV] as any) : ([] as any)));
  vi.mocked(api.getSeries).mockResolvedValue([] as any);
  vi.mocked(api.getContinueList).mockResolvedValue([] as any);
  vi.mocked(api.getPublicSettings).mockResolvedValue({} as any);
  vi.mocked(api.getRandomAd).mockResolvedValue(null as any);
  vi.mocked(api.getSeriesContent).mockResolvedValue({ seasons: [], episodes: [EP] } as any);
  vi.mocked(api.getEpisodesBySeries).mockResolvedValue([EP] as any);
  vi.mocked(api.getSeriesById).mockResolvedValue(obraV as any);
  vi.mocked(api.getFavorites).mockResolvedValue([] as any);
  vi.mocked(api.getSeriesVote).mockResolvedValue({ myVote: null, likes: 0 } as any);
  vi.mocked(api.getSuperReaderMin).mockResolvedValue({ minCents: 500 } as any);
  vi.mocked(api.getMinhaSinalizacao).mockResolvedValue({ jaSinalizada: false } as any);
  vi.mocked(api.getColecao).mockResolvedValue(colecao as any);
  vi.mocked(api.minhasColecoes).mockResolvedValue([{ _id: 'c1', title: 'Minha lista salva', description: '', cover_image: '', total: 1 }]);
});
afterEach(() => { cleanup(); window.history.replaceState({}, '', '/'); });

describe('link da coleção, sem conta', () => {
  it('abre a coleção em vez da tela de login e limpa a URL', async () => {
    window.history.pushState({}, '', `/colecao/${ID}`);
    render(<App />);
    expect(await screen.findByText('Para ler à noite')).toBeInTheDocument();
    expect(api.getColecao).toHaveBeenCalledWith(ID);
    expect(screen.queryByPlaceholderText('E-mail')).not.toBeInTheDocument();
    expect(window.location.pathname).toBe('/');
    // Ainda não é "visitante" por ter aberto o link: só ao tocar num item.
    expect(localStorage.getItem('lorflux_guest')).toBeNull();
  });

  it('tocar numa obra entra como visitante e abre a ficha dela na aba certa', async () => {
    window.history.pushState({}, '', `/colecao/${ID}`);
    render(<App />);
    fireEvent.click(await screen.findByText('Mar Aberto'));
    await screen.findByText('VERTICALSHOW');
    await screen.findByText(EP.title);
    expect(abaAtiva('V-SHOW')).toBe(true);
    expect(localStorage.getItem('lorflux_guest')).toBe('1');
    expect(screen.queryByText('Para ler à noite')).not.toBeInTheDocument();
  });

  it('tocar num capítulo abre o capítulo pelo fluxo normal (o player de sempre recebe o episódio)', async () => {
    window.history.pushState({}, '', `/colecao/${ID}`);
    render(<App />);
    fireEvent.click(await screen.findByText('A travessia'));
    expect(await screen.findByText('PLAYER: A travessia')).toBeInTheDocument();
    expect(api.getSeriesContent).toHaveBeenCalledWith('s-v');
  });

  it('o voltar do visitante leva à tela de entrada (não há catálogo sem escolher visitante ou conta)', async () => {
    window.history.pushState({}, '', `/colecao/${ID}`);
    render(<App />);
    await screen.findByText('Para ler à noite');
    fireEvent.click(screen.getByRole('button', { name: 'Voltar' }));
    expect(await screen.findByPlaceholderText('E-mail')).toBeInTheDocument();
  });

  it('"Entrar" no meio da coleção: depois do login a pessoa volta para ela, não para o catálogo', async () => {
    window.history.pushState({}, '', `/colecao/${ID}`);
    vi.mocked(api.login).mockResolvedValue(fakeUser);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Entrar ou criar conta' }));
    fireEvent.change(await screen.findByPlaceholderText('E-mail'), { target: { value: 'leitor@lorflux.com' } });
    fireEvent.change(screen.getByPlaceholderText(/Senha \(mín/), { target: { value: 'senha1234' } });
    fireEvent.click(screen.getByRole('button', { name: 'Entrar' }));
    expect(await screen.findByText('Para ler à noite')).toBeInTheDocument();
    expect(screen.queryByText('CINECOMICS')).not.toBeInTheDocument();
    // E o botão de entrar some: agora há conta.
    expect(screen.queryByRole('button', { name: 'Entrar ou criar conta' })).not.toBeInTheDocument();
  });
});

describe('link da coleção, com conta', () => {
  it('sessão restaurada: abre a coleção, e o voltar leva ao catálogo', async () => {
    window.history.pushState({}, '', `/colecao/${ID}`);
    vi.mocked(api.bootstrapSession).mockResolvedValue(fakeUser);
    render(<App />);
    expect(await screen.findByText('Para ler à noite')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Voltar' }));
    await screen.findByText('CINECOMICS');
    expect(abaAtiva('ANICOM')).toBe(true);
  });

  it('sob StrictMode a 2ª restauração de sessão não derruba a coleção para o catálogo', async () => {
    window.history.pushState({}, '', `/colecao/${ID}`);
    let primeiro: (v: any) => void = () => {};
    let segundo: (v: any) => void = () => {};
    vi.mocked(api.bootstrapSession)
      .mockImplementationOnce(() => new Promise((res) => { primeiro = res; }))
      .mockImplementationOnce(() => new Promise((res) => { segundo = res; }));
    render(<React.StrictMode><App /></React.StrictMode>);
    await waitFor(() => expect(api.bootstrapSession).toHaveBeenCalledTimes(2));
    await act(async () => { primeiro(fakeUser); });
    expect(await screen.findByText('Para ler à noite')).toBeInTheDocument();
    await act(async () => { segundo(fakeUser); });
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByText('Para ler à noite')).toBeInTheDocument();
    expect(screen.queryByText('CINECOMICS')).not.toBeInTheDocument();
  });
});

describe('sem link de coleção nada muda', () => {
  it('sessão restaurada cai na aba inicial; sem sessão, na tela de entrada', async () => {
    vi.mocked(api.bootstrapSession).mockResolvedValueOnce(fakeUser);
    const { unmount } = render(<App />);
    await screen.findByText('CINECOMICS');
    expect(api.getColecao).not.toHaveBeenCalled();
    unmount();
    render(<App />);
    expect(await screen.findByPlaceholderText('E-mail')).toBeInTheDocument();
    expect(api.getColecao).not.toHaveBeenCalled();
  });

  it('um caminho parecido, mas que não é a coleção, não abre coleção', async () => {
    window.history.pushState({}, '', '/colecao/lixo');
    render(<App />);
    expect(await screen.findByPlaceholderText('E-mail')).toBeInTheDocument();
    expect(api.getColecao).not.toHaveBeenCalled();
  });
});

describe('Minhas coleções, pela Conta', () => {
  it('a Conta tem o botão, a lista abre e tocar numa coleção abre a tela dela; voltar volta para a lista', async () => {
    vi.mocked(api.bootstrapSession).mockResolvedValue(fakeUser);
    render(<App />);
    await screen.findByText('CINECOMICS');
    fireEvent.click(screen.getByText('Conta').closest('button')!);
    fireEvent.click(await screen.findByRole('button', { name: /MINHAS COLEÇÕES/ }));
    expect(await screen.findByText('Minha lista salva')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Minha lista salva'));
    expect(await screen.findByText('Para ler à noite')).toBeInTheDocument();
    expect(api.getColecao).toHaveBeenCalledWith('c1');
    fireEvent.click(screen.getByRole('button', { name: 'Voltar' }));
    expect(await screen.findByText('Minha lista salva')).toBeInTheDocument();
  });

  it('o visitante não vê o botão', async () => {
    localStorage.setItem('lorflux_guest', '1');
    render(<App />);
    await screen.findByText('CINECOMICS');
    fireEvent.click(screen.getByText('Conta').closest('button')!);
    // A Conta do visitante já montou (links de privacidade só existem nela).
    await screen.findByRole('button', { name: 'Privacidade' });
    expect(screen.queryByRole('button', { name: /MINHAS COLEÇÕES/ })).not.toBeInTheDocument();
  });
});

/**
 * Relato do Vin (21/12/2026, conversa 17925741): com o app Android JÁ ABERTO,
 * tocar no link da coleção só trazia o app para a frente, na aba Anicom; com o
 * app fechado funcionava. O Chrome não recarrega a página do app aberto: entrega
 * o endereço pela `window.launchQueue`. Aqui a fila é simulada como o Chrome faz.
 * NÃO GARANTE: o comportamento do Chrome no aparelho (só no celular).
 */
describe('link da coleção com o app já aberto (launchQueue)', () => {
  let consumidor: ((p: { targetURL?: string }) => void) | null = null;
  beforeEach(() => {
    consumidor = null;
    (window as any).launchQueue = { setConsumer: (fn: any) => { consumidor = fn; } };
  });
  afterEach(() => { delete (window as any).launchQueue; });

  it('com conta, parado na aba Anicom: o link novo abre a coleção', async () => {
    vi.mocked(api.bootstrapSession).mockResolvedValue(fakeUser);
    render(<App />);
    await screen.findByText('CINECOMICS');
    expect(abaAtiva('ANICOM')).toBe(true);
    expect(consumidor).not.toBeNull();
    await act(async () => { consumidor!({ targetURL: `https://www.lorflux.com/colecao/${ID}` }); });
    expect(await screen.findByText('Para ler à noite')).toBeInTheDocument();
    expect(api.getColecao).toHaveBeenCalledWith(ID);
    fireEvent.click(screen.getByRole('button', { name: 'Voltar' }));
    await screen.findByText('CINECOMICS');
  });

  it('sem conta, na tela de entrada: o link novo também abre a coleção', async () => {
    render(<App />);
    await screen.findByPlaceholderText('E-mail');
    await act(async () => { consumidor!({ targetURL: `https://www.lorflux.com/colecao/${ID}` }); });
    expect(await screen.findByText('Para ler à noite')).toBeInTheDocument();
  });

  it('abrir o app pelo ícone (endereço da raiz) ou link de outro site não mexe na tela', async () => {
    vi.mocked(api.bootstrapSession).mockResolvedValue(fakeUser);
    render(<App />);
    await screen.findByText('CINECOMICS');
    await act(async () => {
      consumidor!({ targetURL: 'https://www.lorflux.com/' });
      consumidor!({ targetURL: `https://golpe.example/colecao/${ID}` });
      consumidor!({});
    });
    expect(api.getColecao).not.toHaveBeenCalled();
    expect(abaAtiva('ANICOM')).toBe(true);
  });
});
