/**
 * Lorwriter como aba do Meu Estúdio (Fase 8, frente 3, parte 3).
 * Garante: a aba abre a moldura; fechar, trocar de tela e sessão expirada não a
 * desmontam (perderia texto não gravado); sair da conta com texto pendente
 * pergunta; outra conta não herda a moldura; só a própria moldura avisa pendência.
 * NÃO garante o Lorwriter em si (repositório dele): ver o ponta a ponta.
 */
import React, { useEffect, useState } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import '@testing-library/jest-dom';

vi.mock('../../services/api', () => ({
  api: {
    getMeuEstudio: vi.fn().mockResolvedValue({ canais: [{ channelId: 'c1', name: 'Canal', avatar: null, obras: 0, pendentes: 0, mensagensNaoLidas: 0 }] }),
    getPortalResumo: vi.fn().mockResolvedValue({ period: '2026-12', status: 'aberto', canais: [], superReader: { porCanal: [] }, periodosFechadosDisponiveis: [] }),
    getPortalSeries: vi.fn().mockResolvedValue({ series: [] }),
    getPortalMensagens: vi.fn().mockResolvedValue({ canalId: 'c1', mensagens: [] }),
  },
}));
import PortalEstudio from '../../components/PortalEstudio';
import { LorwriterProvider, useLorwriter } from '../../components/LorwriterNoEstudio';
import { TRANSLATIONS } from '../../i18n/translations';

// O App em miniatura: conta logada, troca de tela e saída da conta.
const Miniatura = () => {
  const lw = useLorwriter();
  const [conta, setConta] = useState<string | null>('autor-a');
  const [tela, setTela] = useState('estudio');
  useEffect(() => { lw.definirConta(conta); }, [conta, lw]);
  return (
    <>
      {tela === 'estudio' && <PortalEstudio onClose={() => setTela('conta')} />}
      <button onClick={() => setConta(null)}>expirou</button>
      <button onClick={() => setConta('autor-a')}>entrou a</button>
      <button onClick={() => setConta('autor-b')}>entrou b</button>
      <button onClick={() => { if (lw.podeSair()) { lw.encerrar(); setConta(null); } }}>sair da conta</button>
    </>
  );
};
const avisar = (pending: boolean, source: any, origin = window.location.origin) => act(() => {
  window.dispatchEvent(new MessageEvent('message', { data: { type: 'lorwriter:pending', pending }, origin, source }));
});
const clicar = (nome: string) => fireEvent.click(screen.getByRole('button', { name: nome }));
async function abrir() {
  render(<LorwriterProvider><Miniatura /></LorwriterProvider>);
  const botao = await screen.findByRole('button', { name: 'Lorwriter' });
  expect(screen.queryByTitle('Lorwriter')).toBeNull();
  fireEvent.click(botao);
  return screen.getByTitle('Lorwriter') as HTMLIFrameElement;
}

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('Lorwriter no Meu Estúdio', () => {
  it('voltar, sair do Meu Estúdio e sessão expirada mantêm a mesma moldura', async () => {
    const moldura = await abrir();
    expect(moldura).toHaveAttribute('src', '/lorwriter/');
    expect(localStorage.getItem('lorwriter:lang')).toBe('pt-BR');
    clicar(TRANSLATIONS.pt['portal.lorwriter.back']);
    expect(screen.getByTestId('lorwriter-no-estudio')).toHaveClass('hidden');
    clicar(TRANSLATIONS.pt['common.back']);
    expect(screen.queryByTestId('portal-estudio')).toBeNull();
    clicar('expirou');
    clicar('entrou a');
    expect(screen.getByTitle('Lorwriter')).toBe(moldura);
  });

  it('outra conta não herda a moldura da anterior', async () => {
    await abrir();
    clicar('expirou');
    clicar('entrou b');
    expect(screen.queryByTitle('Lorwriter')).toBeNull();
  });

  it('sair da conta com texto pendente pergunta; sem pendência sai direto', async () => {
    const moldura = await abrir();
    const pergunta = vi.spyOn(window, 'confirm').mockReturnValue(false);
    avisar(true, moldura.contentWindow);
    clicar('sair da conta');
    expect(pergunta).toHaveBeenCalledTimes(1);
    expect(screen.getByTitle('Lorwriter')).toBe(moldura);
    avisar(false, moldura.contentWindow);
    clicar('sair da conta');
    expect(pergunta).toHaveBeenCalledTimes(1);
    expect(screen.queryByTitle('Lorwriter')).toBeNull();
  });

  it('aviso de outra janela ou de outra origem é ignorado', async () => {
    const moldura = await abrir();
    const pergunta = vi.spyOn(window, 'confirm').mockReturnValue(false);
    avisar(true, window);
    avisar(true, moldura.contentWindow, 'https://outro.site');
    clicar('sair da conta');
    expect(pergunta).not.toHaveBeenCalled();
  });

  it('textos nos 4 idiomas', () => {
    for (const l of ['pt', 'en', 'es', 'zh'] as const) {
      for (const k of ['portal.tabLorwriter', 'portal.lorwriter.back', 'portal.lorwriter.pending'] as const) expect(TRANSLATIONS[l][k], `${l} ${k}`).toBeTruthy();
    }
  });
});
