/**
 * Teste de regressao (revisao da fase 7, 07/12/2026, achado B2): ao trocar de
 * episodio no player, o <track> da legenda ficava apontando para o blob do
 * episodio ANTERIOR, que o player ja tinha revogado, ate a legenda do episodio
 * novo chegar (e para sempre se ela nao chegasse). components/VerticalPlayer.tsx.
 *
 * O que o espectador via: legenda morta (ou, em alguns navegadores, a do episodio
 * anterior) por instantes. O teste troca o episodio com a legenda nova ainda a
 * caminho e exige que nenhum <track> aponte para blob revogado.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { Video, User } from '../../types';

vi.mock('hls.js', () => {
  const instance: any = {
    loadSource: vi.fn(), attachMedia: vi.fn(), recoverMediaError: vi.fn(), on: vi.fn(),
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
    getSignedVideoUrl: vi.fn().mockResolvedValue('https://vz.b-cdn.net/guid/playlist.m3u8?token=t&expires=1'),
    getProgressForEpisode: vi.fn().mockResolvedValue(null),
    saveProgress: vi.fn().mockResolvedValue({}),
    getLegendaTexto: vi.fn(),
  },
}));

import { api } from '../../services/api';
import { I18nProvider } from '../../contexts/I18nContext';
import VerticalPlayer from '../../components/VerticalPlayer';

const assinante = { id: 'u1', email: 'u@lorflux.test', nome: 'U', role: 'user', isPremium: true, avatar: '', provider: 'local', criadoEm: '', followingChannelIds: [] } as unknown as User;
const video = (id: string): Video => ({
  id, titulo: `Episodio ${id}`, categoria: '', descricao: '', duracao: 0, arquivoUrl: '', bunnyVideoId: `guid-${id}`, thumbnailUrl: '',
  isPremium: false, criadoEm: '', type: 'vcine', legendas: ['pt'],
});

const revogados = new Set<string>();
let n = 0;

beforeEach(() => {
  HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
  revogados.clear(); n = 0;
  (URL as any).createObjectURL = vi.fn(() => `blob:legenda-${++n}`);
  (URL as any).revokeObjectURL = vi.fn((u: string) => { revogados.add(u); });
  (window as any).matchMedia = vi.fn((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  localStorage.setItem('lorflux_language', 'pt');
});

const tela = (v: Video) => <I18nProvider><VerticalPlayer video={v} user={assinante} onClose={vi.fn()} /></I18nProvider>;
const srcsDasFaixas = (c: HTMLElement) => Array.from(c.querySelectorAll('track')).map(t => t.getAttribute('src'));

describe('trocar de episodio com legenda', () => {
  it('enquanto a legenda do episodio novo nao chega, nenhuma faixa aponta para blob revogado', async () => {
    vi.mocked(api.getLegendaTexto).mockReset().mockResolvedValueOnce('WEBVTT\n\n00:01.000 --> 00:02.000\nUm\n');
    const { container, rerender } = render(tela(video('ep-1')));
    await waitFor(() => expect(srcsDasFaixas(container)).toEqual(['blob:legenda-1']));

    // O episodio 2 tem a legenda a caminho (ainda nao respondeu).
    let chegou!: (t: string) => void;
    vi.mocked(api.getLegendaTexto).mockReturnValueOnce(new Promise<string>(r => { chegou = r; }));
    rerender(tela(video('ep-2')));
    await waitFor(() => expect(revogados.has('blob:legenda-1')).toBe(true));
    await act(async () => { await Promise.resolve(); });
    expect(srcsDasFaixas(container).filter(s => s && revogados.has(s))).toEqual([]);

    // Quando chega, a faixa nova entra.
    await act(async () => { chegou('WEBVTT\n\n00:01.000 --> 00:02.000\nDois\n'); });
    await waitFor(() => expect(srcsDasFaixas(container)).toEqual(['blob:legenda-2']));
  });

  it('legenda do episodio novo que falha ao carregar: o player fica sem faixa, nao com a morta do anterior', async () => {
    vi.mocked(api.getLegendaTexto).mockReset().mockResolvedValueOnce('WEBVTT\n\n00:01.000 --> 00:02.000\nUm\n');
    const { container, rerender } = render(tela(video('ep-1')));
    await waitFor(() => expect(srcsDasFaixas(container)).toEqual(['blob:legenda-1']));
    vi.mocked(api.getLegendaTexto).mockRejectedValueOnce(new Error('502'));
    rerender(tela(video('ep-2')));
    await waitFor(() => expect(revogados.has('blob:legenda-1')).toBe(true));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(srcsDasFaixas(container)).toEqual([]);
  });
});
