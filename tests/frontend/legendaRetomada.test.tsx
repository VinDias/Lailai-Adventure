/**
 * Bug de 07/12/2026 (cliente Vin, 99): a legenda em português (a do idioma do
 * site, ligada sozinha) sumia ao fechar o vídeo no meio e abrir de novo de onde
 * parou; as legendas escolhidas à mão funcionavam. components/VerticalPlayer.tsx.
 *
 * CAUSA: o hls.js apaga as cues de TODAS as faixas de texto do <video> quando
 * anexa a mídia (TimelineController._cleanTracks, hls.js 1.6.15, confirmado em
 * Chrome real). Na 2ª abertura o texto da legenda vem do cache do navegador
 * (Cache-Control private, max-age=300) ANTES da URL assinada do vídeo; o <track>
 * já está no DOM quando o hls anexa e fica vazio. A faixa escolhida à mão entra
 * depois do attach e escapa.
 *
 * O mock do hls.js abaixo faz o mesmo que o real: marca como "apagado" todo
 * <track> presente no DOM quando a mídia é anexada (ou recuperada de erro).
 * Cada teste exige que NENHUM <track> final seja um dos apagados.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { Video, User } from '../../types';

const apagados = new WeakSet<Element>();
const hlsState: { erro?: (e: any, d: any) => void; media?: HTMLElement } = {};
const apagarCues = (media?: HTMLElement) => media?.querySelectorAll('track').forEach(t => apagados.add(t));

vi.mock('hls.js', () => {
  const instance: any = {
    loadSource: vi.fn(),
    attachMedia: vi.fn((media: HTMLElement) => { hlsState.media = media; apagarCues(media); }),
    recoverMediaError: vi.fn(() => apagarCues(hlsState.media)),
    on: vi.fn((ev: string, fn: any) => { if (ev === 'e') hlsState.erro = fn; }),
    destroy: vi.fn(), startLoad: vi.fn(), currentLevel: -1, audioTrack: 0, levels: [],
  };
  const Ctor: any = vi.fn(function HlsMock() { return instance; });
  Ctor.isSupported = vi.fn(() => true);
  Ctor.Events = { MANIFEST_PARSED: 'm', AUDIO_TRACKS_UPDATED: 'a', AUDIO_TRACK_SWITCHED: 's', ERROR: 'e' };
  Ctor.ErrorTypes = { NETWORK_ERROR: 'n', MEDIA_ERROR: 'media' };
  return { default: Ctor };
});
vi.mock('../../config/api', () => ({ default: 'http://localhost:3000' }));
vi.mock('../../components/AdComponent', () => ({ default: () => null }));
vi.mock('../../services/api', () => ({
  api: {
    getMyVote: vi.fn().mockResolvedValue(null), vote: vi.fn(), removeVote: vi.fn(),
    getSignedVideoUrl: vi.fn(),
    getProgressForEpisode: vi.fn(),
    saveProgress: vi.fn().mockResolvedValue({}),
    getLegendaTexto: vi.fn(),
  },
}));

import { api } from '../../services/api';
import { I18nProvider } from '../../contexts/I18nContext';
import VerticalPlayer from '../../components/VerticalPlayer';

const assinante = { id: 'u1', email: 'u@lorflux.test', nome: 'U', role: 'user', isPremium: true, avatar: '', provider: 'local', criadoEm: '', followingChannelIds: [] } as unknown as User;
const video = (extra: Partial<Video> = {}): Video => ({
  id: 'ep-1', titulo: 'Episodio', categoria: '', descricao: '', duracao: 0, arquivoUrl: '', bunnyVideoId: 'guid', thumbnailUrl: '',
  isPremium: false, criadoEm: '', type: 'vcine', legendas: ['pt', 'en'], ...extra,
});
const URL_ASSINADA = 'https://vz.b-cdn.net/guid/playlist.m3u8?token=t&expires=1';

beforeEach(() => {
  HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
  (URL as any).createObjectURL = vi.fn(() => `blob:legenda-${Math.random().toString(36).slice(2)}`);
  (URL as any).revokeObjectURL = vi.fn();
  (window as any).matchMedia = vi.fn((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  localStorage.setItem('lorflux_language', 'pt');
  hlsState.erro = undefined; hlsState.media = undefined;
  vi.mocked(api.getLegendaTexto).mockReset().mockResolvedValue('WEBVTT\n\n00:01.000 --> 00:02.000\nOi\n');
  vi.mocked(api.getProgressForEpisode).mockReset().mockResolvedValue({ percent: 0.4, position: 120 } as any);
});

const abrir = (v: Video) => render(<I18nProvider><VerticalPlayer video={v} user={assinante} onClose={vi.fn()} /></I18nProvider>);
const faixasVivas = (c: HTMLElement) => Array.from(c.querySelectorAll('track'));

describe('legenda em português ao reabrir o vídeo de onde parou (hls.js apaga as cues ao anexar)', () => {
  it('legenda do cache chega ANTES da URL assinada: a faixa que fica no player não pode ser a apagada pelo hls', async () => {
    let liberar!: (u: string) => void;
    vi.mocked(api.getSignedVideoUrl).mockReset().mockReturnValue(new Promise<string>(r => { liberar = r; }));
    const { container } = abrir(video());
    // a legenda (cache) já está no DOM, a URL assinada ainda não voltou
    await waitFor(() => expect(faixasVivas(container)).toHaveLength(1));
    await act(async () => { liberar(URL_ASSINADA); });
    await waitFor(() => expect(hlsState.media).toBeDefined());
    await waitFor(() => expect(screen.getByRole('button', { name: 'PT-BR' })).toHaveAttribute('aria-pressed', 'true'));
    const t = faixasVivas(container);
    expect(t).toHaveLength(1);
    expect(t[0].getAttribute('srclang')).toBe('pt');
    expect(t[0].hasAttribute('default')).toBe(true);
    expect(apagados.has(t[0])).toBe(false);
  });

  it('erro de mídia recuperado pelo hls (recoverMediaError religa a mídia) também apaga: a faixa é refeita', async () => {
    vi.mocked(api.getSignedVideoUrl).mockReset().mockResolvedValue(URL_ASSINADA);
    const { container } = abrir(video());
    await waitFor(() => expect(hlsState.erro).toBeDefined());
    await waitFor(() => expect(faixasVivas(container)).toHaveLength(1));
    await act(async () => { await Promise.resolve(); });
    await act(async () => { hlsState.erro!('e', { fatal: true, type: 'media' }); });
    const t = faixasVivas(container);
    expect(t).toHaveLength(1);
    expect(apagados.has(t[0])).toBe(false);
  });

  it('abertura normal (sem espera): a faixa final também nasce depois do attach e fica estável', async () => {
    vi.mocked(api.getSignedVideoUrl).mockReset().mockResolvedValue(URL_ASSINADA);
    const { container } = abrir(video());
    await waitFor(() => expect(hlsState.media).toBeDefined());
    await waitFor(() => expect(faixasVivas(container)).toHaveLength(1));
    const antes = faixasVivas(container)[0];
    await act(async () => { await Promise.resolve(); });
    expect(faixasVivas(container)[0]).toBe(antes);
    expect(apagados.has(antes)).toBe(false);
  });
});
