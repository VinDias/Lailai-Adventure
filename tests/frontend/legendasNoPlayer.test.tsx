/**
 * Fase 7, frente B, item 1 (legendas no player) e o extra da tela cheia
 * automática no player de vídeo (combinado em 30/11/2026).
 * components/VerticalPlayer.tsx.
 *
 * O QUE ESTE ARQUIVO GARANTE (jsdom, API de tela cheia falsa)
 * LEGENDAS
 * - episódio sem legenda: nenhum seletor aparece;
 * - o idioma da pessoa já vem selecionado quando o episódio tem legenda nele
 *   (o texto é pedido à API com o login e entregue ao <track>);
 * - sem legenda no idioma da pessoa: começa sem legenda e não pede nada;
 * - escolher outro idioma troca a faixa; "Sem legenda" desliga;
 * - legenda que não carrega não derruba o player.
 * TELA CHEIA
 * - em aparelho de toque, abrir o vídeo pede tela cheia para a PÁGINA; no
 *   computador, na prévia do moderador e no convite de conteúdo pago, não;
 * - o pedido vale também durante o anúncio (o toque que abriu o vídeo);
 * - navegador recusou: o primeiro toque no vídeo tenta de novo, sem erro;
 * - o "voltar" do Android (sai da tela cheia) fecha o player de uma vez;
 * - fechar o player sai da tela cheia; com a página em tela cheia o botão de
 *   tela cheia some (sairia e fecharia o player).
 *
 * O QUE SÓ SE CONFERE NO APARELHO: a legenda aparecendo sobre o vídeo
 * (textTracks não existe no jsdom), o CORS do CDN, a barra do sistema sumindo
 * na TWA instalada e o gesto de voltar.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { Video, User } from '../../types';

vi.mock('hls.js', () => {
  const instance = { loadSource: vi.fn(), attachMedia: vi.fn(), on: vi.fn(), destroy: vi.fn(), startLoad: vi.fn(), recoverMediaError: vi.fn(), currentLevel: -1, audioTrack: 0, levels: [] };
  const Ctor: any = vi.fn(function HlsMock() { return instance; });
  Ctor.isSupported = vi.fn(() => true);
  Ctor.Events = { MANIFEST_PARSED: 'm', AUDIO_TRACKS_UPDATED: 'a', AUDIO_TRACK_SWITCHED: 's', ERROR: 'e' };
  Ctor.ErrorTypes = { NETWORK_ERROR: 'n', MEDIA_ERROR: 'm' };
  return { default: Ctor };
});
vi.mock('../../config/api', () => ({ default: 'http://localhost:3000' }));
vi.mock('../../components/AdComponent', () => ({
  default: ({ onFinish }: { onFinish: () => void }) => <div data-testid="ad-component"><button onClick={onFinish}>Fechar Anúncio</button></div>,
}));
vi.mock('../../services/api', () => ({
  api: {
    getMyVote: vi.fn().mockResolvedValue(null), vote: vi.fn(), removeVote: vi.fn(),
    getSignedVideoUrl: vi.fn(),
    getProgressForEpisode: vi.fn().mockResolvedValue(null),
    saveProgress: vi.fn().mockResolvedValue({}),
    getLegendaTexto: vi.fn(),
  },
}));

import { api } from '../../services/api';
import { I18nProvider } from '../../contexts/I18nContext';
import VerticalPlayer from '../../components/VerticalPlayer';

const assinante = { id: 'u1', email: 'u@lorflux.test', nome: 'U', role: 'user', isPremium: true, avatar: '', provider: 'local', criadoEm: '', followingChannelIds: [] } as unknown as User;
const gratuito = { ...assinante, isPremium: false } as User;
const video = (extra: Partial<Video> = {}): Video => ({
  id: 'ep-1', titulo: 'Episodio', categoria: '', descricao: '', duracao: 0, arquivoUrl: '', bunnyVideoId: 'guid', thumbnailUrl: '',
  isPremium: false, criadoEm: '', type: 'vcine', ...extra,
});

// ─── Fullscreen API falsa (mesmo molde de leitorTelaCheia.test.tsx) ──────────
let elementoEmTelaCheia: Element | null;
let pedir: ReturnType<typeof vi.fn>;
let aceitar: boolean;
let toque: boolean;
const raiz = document.documentElement as any;

beforeEach(() => {
  elementoEmTelaCheia = null; aceitar = true; toque = true;
  pedir = vi.fn(function (this: Element) {
    if (!aceitar) return Promise.reject(new TypeError('Permissions check failed'));
    elementoEmTelaCheia = this;
    document.dispatchEvent(new Event('fullscreenchange'));
    return Promise.resolve();
  });
  raiz.requestFullscreen = pedir;
  (document as any).exitFullscreen = vi.fn(() => { elementoEmTelaCheia = null; document.dispatchEvent(new Event('fullscreenchange')); return Promise.resolve(); });
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => elementoEmTelaCheia });
  (window as any).matchMedia = vi.fn((q: string) => ({ matches: q.includes('pointer: coarse') ? toque : false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
  (URL as any).createObjectURL = vi.fn((b: Blob) => `blob:legenda-${Math.random().toString(36).slice(2)}`);
  (URL as any).revokeObjectURL = vi.fn();
  localStorage.removeItem('lorflux_language');
  vi.mocked(api.getSignedVideoUrl).mockReset().mockResolvedValue('https://vz.b-cdn.net/guid/playlist.m3u8?token=t&expires=1');
  vi.mocked(api.getLegendaTexto).mockReset().mockResolvedValue('WEBVTT\n\n00:01.000 --> 00:02.000\nOi\n');
});
afterEach(() => {
  delete raiz.requestFullscreen;
  delete (document as any).exitFullscreen;
  delete (document as any).fullscreenElement;
  delete (window as any).matchMedia;
});

const assentar = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
function abrir(v: Video, { user = assinante, lang = 'pt', ...props }: { user?: User | null; lang?: string; previa?: boolean; onClose?: () => void } = {}) {
  localStorage.setItem('lorflux_language', lang);
  const onClose = props.onClose ?? vi.fn();
  const r = render(<I18nProvider><VerticalPlayer video={v} user={user} onClose={onClose} previa={props.previa} /></I18nProvider>);
  return { onClose, ...r };
}
const faixas = (c: HTMLElement) => Array.from(c.querySelectorAll('track')).map(t => ({ lang: t.getAttribute('srclang'), padrao: t.hasAttribute('default'), src: t.getAttribute('src') }));

describe('legendas no player', () => {
  it('episódio sem legenda: nenhum seletor de legenda', async () => {
    abrir(video());
    await assentar();
    expect(screen.queryByRole('group', { name: 'Legendas' })).toBeNull();
    expect(api.getLegendaTexto).not.toHaveBeenCalled();
  });

  it('o idioma da pessoa já vem selecionado: texto pedido à API e <track> do idioma ligado', async () => {
    const { container } = abrir(video({ legendas: ['en', 'pt'] }), { lang: 'pt' });
    await waitFor(() => expect(api.getLegendaTexto).toHaveBeenCalledWith('ep-1', 'pt'));
    expect(api.getLegendaTexto).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole('button', { name: 'PT-BR' })).toHaveAttribute('aria-pressed', 'true'));
    expect(screen.getByRole('button', { name: 'English' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Sem legenda' })).toHaveAttribute('aria-pressed', 'false');
    const t = faixas(container);
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ lang: 'pt', padrao: true });
    expect(t[0].src).toMatch(/^blob:/);
  });

  it('pessoa com a interface em inglês: a legenda em inglês é a pré-selecionada', async () => {
    abrir(video({ legendas: ['pt', 'en', 'es'] }), { lang: 'en' });
    await waitFor(() => expect(api.getLegendaTexto).toHaveBeenCalledWith('ep-1', 'en'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'English' })).toHaveAttribute('aria-pressed', 'true'));
  });

  it('sem legenda no idioma da pessoa: começa sem legenda e não pede nada', async () => {
    const { container } = abrir(video({ legendas: ['en', 'es'] }), { lang: 'zh' });
    await assentar();
    expect(api.getLegendaTexto).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '关闭字幕' })).toHaveAttribute('aria-pressed', 'true'); // interface em chinês
    expect(faixas(container)).toHaveLength(0);
  });

  it('escolher outro idioma troca a faixa; "Sem legenda" desliga; voltar a um idioma já lido não pede de novo', async () => {
    const { container } = abrir(video({ legendas: ['pt', 'en'] }), { lang: 'pt' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'PT-BR' })).toHaveAttribute('aria-pressed', 'true'));

    fireEvent.click(screen.getByRole('button', { name: 'English' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'English' })).toHaveAttribute('aria-pressed', 'true'));
    expect(api.getLegendaTexto).toHaveBeenLastCalledWith('ep-1', 'en');
    expect(faixas(container).find(f => f.lang === 'en')?.padrao).toBe(true);
    expect(faixas(container).find(f => f.lang === 'pt')?.padrao).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Sem legenda' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sem legenda' })).toHaveAttribute('aria-pressed', 'true'));
    expect(faixas(container).some(f => f.padrao)).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'PT-BR' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'PT-BR' })).toHaveAttribute('aria-pressed', 'true'));
    expect(api.getLegendaTexto).toHaveBeenCalledTimes(2); // pt, en; o pt de volta veio da memória
  });

  it('legenda que não carrega não derruba o player nem marca o idioma como ligado', async () => {
    vi.mocked(api.getLegendaTexto).mockRejectedValue(new Error('Legenda indisponível (502)'));
    const { container } = abrir(video({ legendas: ['pt'] }), { lang: 'pt' });
    await waitFor(() => expect(api.getLegendaTexto).toHaveBeenCalled());
    await assentar();
    expect(container.querySelector('video')).not.toBeNull();
    expect(screen.queryByText('Vídeo indisponível')).toBeNull();
    expect(screen.getByRole('button', { name: 'PT-BR' })).toHaveAttribute('aria-pressed', 'false');
    expect(faixas(container)).toHaveLength(0);
  });

  it('as URLs de Blob são liberadas quando o player fecha', async () => {
    const { unmount } = abrir(video({ legendas: ['pt'] }), { lang: 'pt' });
    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalled());
    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalled();
  });
});

describe('player de vídeo em tela cheia no celular', () => {
  it('abrir o vídeo pede tela cheia para a página inteira, uma vez', async () => {
    abrir(video());
    await assentar();
    expect(pedir).toHaveBeenCalledTimes(1);
    expect(pedir.mock.contexts[0]).toBe(document.documentElement);
    expect(pedir).toHaveBeenCalledWith({ navigationUI: 'hide' });
  });

  it('no computador (ponteiro fino) nada é pedido', async () => {
    toque = false;
    abrir(video());
    await assentar();
    expect(pedir).not.toHaveBeenCalled();
  });

  it('onde a API não existe, nada acontece e nada quebra', async () => {
    delete raiz.requestFullscreen;
    const { container } = abrir(video());
    await assentar();
    expect(container.querySelector('video')).not.toBeNull();
  });

  it('prévia do moderador e convite de conteúdo pago não pedem tela cheia', async () => {
    abrir(video(), { previa: true });
    await assentar();
    expect(pedir).not.toHaveBeenCalled();
    abrir(video({ bloqueio: { motivo: 'assinatura_necessaria' } }), { user: gratuito });
    await assentar();
    expect(pedir).not.toHaveBeenCalled();
  });

  it('com anúncio antes do vídeo, a tela cheia já é pedida (o toque que abriu o vídeo) e continua depois do anúncio', async () => {
    abrir(video(), { user: gratuito });
    expect(screen.getByTestId('ad-component')).toBeInTheDocument();
    await assentar();
    expect(pedir).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText('Fechar Anúncio'));
    await assentar();
    expect(pedir).toHaveBeenCalledTimes(1);
    expect(elementoEmTelaCheia).toBe(document.documentElement);
  });

  it('navegador recusou: não quebra, o primeiro toque no vídeo tenta de novo, e toque em botão não', async () => {
    aceitar = false;
    const { container } = abrir(video());
    await assentar();
    expect(pedir).toHaveBeenCalledTimes(1);
    expect(container.querySelector('video')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));
    await assentar();
    expect(pedir).toHaveBeenCalledTimes(1); // botão não pede

    aceitar = true;
    fireEvent.click(container.querySelector('video')!);
    await assentar();
    expect(pedir).toHaveBeenCalledTimes(2);
    expect(elementoEmTelaCheia).toBe(document.documentElement);
  });

  it('o "voltar" do Android (só sai da tela cheia) fecha o player de uma vez', async () => {
    const { onClose } = abrir(video());
    await assentar();
    expect(elementoEmTelaCheia).toBe(document.documentElement);
    act(() => { elementoEmTelaCheia = null; document.dispatchEvent(new Event('fullscreenchange')); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('fechar o player sai da tela cheia que ele abriu', async () => {
    const { unmount } = abrir(video());
    await assentar();
    unmount();
    expect((document as any).exitFullscreen).toHaveBeenCalled();
  });

  it('com a página em tela cheia o botão de tela cheia some (sairia e fecharia o player); no computador continua', async () => {
    abrir(video());
    await assentar();
    expect(screen.queryByRole('button', { name: 'Tela cheia' })).toBeNull();
  });

  it('no computador o botão de tela cheia continua lá', async () => {
    toque = false;
    abrir(video());
    await assentar();
    expect(screen.getByRole('button', { name: 'Tela cheia' })).toBeInTheDocument();
  });
});
