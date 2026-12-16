/**
 * Teste de regressao: apagar um PAINEL no meio de um lote de baloes mandava o
 * balao para o painel vizinho (REGRESSOES.md, 24/11/2026, "O que continua
 * aberto"; conserto no servidor em tests/backend/balaoLoteApagarPainel.test.js).
 *
 * DEFEITO (linguagem de negocio): o lote mandava cada balao para o NUMERO do
 * painel que a tela mostrava na hora de montar o lote. Se um painel fosse
 * apagado enquanto os pedidos viajavam, os de depois dele caiam no painel
 * seguinte, sem erro.
 *
 * O QUE GARANTE: as duas telas do lote (Gerenciar Conteudo e Meu Estudio) e o
 * link colado da grade mandam, junto do numero, o `_id` do painel que viram, e
 * o reenvio dos que falharam leva o `_id` do PRIMEIRO envio, mesmo que a lista
 * tenha mudado nesse meio tempo. Sem `_id` na lista (episodio antigo), o pedido
 * sai como antes, so com o numero.
 *
 * O QUE NAO GARANTE: o servidor achar o painel pelo `_id` (ver o teste de backend).
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

vi.mock('../../services/api', () => ({
  api: {
    getAdminContent: vi.fn(),
    listChannels: vi.fn(),
    getEpisode: vi.fn(),
    getEpisodesBySeries: vi.fn(),
    uploadImagesBatchToBunny: vi.fn(),
    updatePanelTranslation: vi.fn(),
    addPanels: vi.fn(),
    getAdminAprovacoes: vi.fn().mockResolvedValue({ itens: [], naoClassificadas: 0 }),
    getMeuEstudio: vi.fn(),
    getPortalResumo: vi.fn(),
    getPortalSeries: vi.fn(),
    getPortalMensagens: vi.fn(),
    uploadPortalImagesBatch: vi.fn(),
    addPortalPainelTraducao: vi.fn(),
    addPortalPaineis: vi.fn(),
  },
}));

import { api } from '../../services/api';
import AdminDashboard from '../../components/Admin/AdminDashboard';
import PortalEstudio from '../../components/PortalEstudio';
import { ViewMode } from '../../types';

const bunny = (urls: string[]) => ({
  results: urls.map((url, index) => ({ success: true, url, filename: `b${index + 1}.png`, index })),
  successCount: urls.length, failCount: 0, total: urls.length,
});
const painelsDoServidor = (comId = true) =>
  Array.from({ length: 4 }, (_, i) => ({ ...(comId ? { _id: `id${i + 1}` } : {}), image_url: `p${i + 1}`, translationLayers: [] as any[] }));

// ---------------------------------------------------------------- Admin ----
const serie = {
  _id: 's1', title: 'The Ha-Qa Stones', content_type: 'hiqua', isPublished: true,
  genre: 'Aventura', content_rating: 'teen', tags: [],
  episodes: [{ _id: 'ep1', title: 'T1 EP2', episode_number: 2, status: 'published' }],
};
let listaAdmin: any[];
let falharNoPainelAdmin: Set<number>;

async function abrirPaineisAdmin() {
  render(<AdminDashboard onLogout={() => {}} currentSubView={ViewMode.ADMIN_CONTENT} setSubView={() => {}} />);
  await screen.findByText('The Ha-Qa Stones');
  fireEvent.click(screen.getByTitle('Gerenciar episódios'));
  fireEvent.click(await screen.findByTitle('Gerenciar painéis'));
  await waitFor(() => expect(api.getEpisode).toHaveBeenCalledWith('ep1'));
}
function selecionarAdmin(qtd: number) {
  const input = document.querySelector('input[accept="image/jpeg,image/png,image/webp"]') as HTMLInputElement;
  fireEvent.change(input, { target: { files: Array.from({ length: qtd }, (_, i) => new File(['x'], `b${i + 1}.png`, { type: 'image/png' })) } });
}

describe('Gerenciar Conteudo: o lote de baloes leva o _id do painel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listaAdmin = painelsDoServidor();
    falharNoPainelAdmin = new Set();
    vi.mocked(api.getAdminContent).mockResolvedValue({ series: [serie] } as any);
    vi.mocked(api.getEpisodesBySeries).mockResolvedValue(serie.episodes as any);
    vi.mocked(api.listChannels).mockResolvedValue([] as any);
    vi.mocked(api.getEpisode).mockImplementation(async () => ({ _id: 'ep1', panels: JSON.parse(JSON.stringify(listaAdmin)) }) as any);
    vi.mocked(api.updatePanelTranslation).mockImplementation(async (_ep: string, idx: number) => {
      if (falharNoPainelAdmin.has(idx)) throw new Error('Erro ao atualizar camada de tradução.');
      return { success: true } as any;
    });
  });

  it('4 baloes: cada pedido sai com o indice E o _id do painel que a tela mostrava', async () => {
    vi.mocked(api.uploadImagesBatchToBunny).mockResolvedValue(bunny(['https://cdn/en1.png', 'https://cdn/en2.png', 'https://cdn/en3.png', 'https://cdn/en4.png']) as any);
    await abrirPaineisAdmin();
    fireEvent.click(screen.getByRole('button', { name: 'EN' }));
    selecionarAdmin(4);
    fireEvent.click(await screen.findByRole('button', { name: /Enviar 4 imagens/i }));
    expect(await screen.findByText(/4 ok/)).toBeInTheDocument();
    expect(vi.mocked(api.updatePanelTranslation).mock.calls).toEqual([
      ['ep1', 0, 'en', 'https://cdn/en1.png', 'id1'],
      ['ep1', 1, 'en', 'https://cdn/en2.png', 'id2'],
      ['ep1', 2, 'en', 'https://cdn/en3.png', 'id3'],
      ['ep1', 3, 'en', 'https://cdn/en4.png', 'id4'],
    ]);
  });

  it('o reenvio dos que falharam leva o _id do primeiro envio, mesmo com a lista mudada (painel #1 apagado)', async () => {
    falharNoPainelAdmin = new Set([1, 3]);
    vi.mocked(api.uploadImagesBatchToBunny).mockResolvedValueOnce(bunny(['https://cdn/es1.png', 'https://cdn/es2.png', 'https://cdn/es3.png', 'https://cdn/es4.png']) as any);
    await abrirPaineisAdmin();
    fireEvent.click(screen.getByRole('button', { name: 'ES' }));
    selecionarAdmin(4);
    fireEvent.click(await screen.findByRole('button', { name: /Enviar 4 imagens/i }));
    await screen.findByText(/2 erros/);

    falharNoPainelAdmin = new Set();
    listaAdmin = listaAdmin.slice(1); // alguem apagou o painel #1: a lista do servidor mudou
    vi.mocked(api.updatePanelTranslation).mockClear();
    vi.mocked(api.uploadImagesBatchToBunny).mockResolvedValueOnce(bunny(['https://cdn/es2-de-novo.png', 'https://cdn/es4-de-novo.png']) as any);
    fireEvent.click(screen.getByRole('button', { name: /Tentar novamente \(2\)/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Enviar 2 imagens/i }));
    await waitFor(() => expect(api.updatePanelTranslation).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.updatePanelTranslation).mock.calls).toEqual([
      ['ep1', 1, 'es', 'https://cdn/es2-de-novo.png', 'id2'],
      ['ep1', 3, 'es', 'https://cdn/es4-de-novo.png', 'id4'],
    ]);
  });

  it('lista sem _id (episodio antigo): o pedido sai como antes, so com o indice', async () => {
    listaAdmin = painelsDoServidor(false);
    vi.mocked(api.uploadImagesBatchToBunny).mockResolvedValue(bunny(['https://cdn/pt1.png']) as any);
    await abrirPaineisAdmin();
    fireEvent.click(screen.getByRole('button', { name: 'ES' }));
    selecionarAdmin(1);
    fireEvent.click(await screen.findByRole('button', { name: /Enviar 1 imagem/i }));
    expect(await screen.findByText(/1 ok/)).toBeInTheDocument();
    expect(vi.mocked(api.updatePanelTranslation).mock.calls).toEqual([['ep1', 0, 'es', 'https://cdn/pt1.png']]);
  });
});

// -------------------------------------------------------------- Portal ----
const serieDraft = { _id: 's-draft', title: 'Obra Rascunho', description: 'Desc', cover_image: '', isPublished: false, submittedAt: null, content_rating_sugerida: null, channelId: 'c1' };
const epPortal = () => ({ _id: 'ep-1', title: 'Cap 1', episode_number: 1, status: 'draft', submittedAt: null, panels: painelsDoServidor() });

describe('Meu Estudio: o lote de baloes leva o _id do painel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getMeuEstudio).mockResolvedValue({ canais: [{ channelId: 'c1', name: 'Canal Um', avatar: null, obras: 1, pendentes: 0, mensagensNaoLidas: 0 }] } as any);
    vi.mocked(api.getPortalResumo).mockResolvedValue({ period: '2026-11', status: 'aberto', canais: [], superReader: { porCanal: [] }, periodosFechadosDisponiveis: [] } as any);
    vi.mocked(api.getPortalSeries).mockResolvedValue({ series: [serieDraft] } as any);
    vi.mocked(api.getPortalMensagens).mockResolvedValue({ canalId: 'c1', mensagens: [] } as any);
    vi.mocked(api.getEpisodesBySeries).mockResolvedValue([epPortal()] as any);
    vi.mocked(api.addPortalPainelTraducao).mockImplementation(async (_id: string, indice: number, language: string, imageUrl: string) =>
      ({ success: true, panel: { image_url: `p${indice + 1}`, translationLayers: [{ language, imageUrl }] } }) as any);
  });

  async function abrirDialogos() {
    render(<PortalEstudio onClose={vi.fn()} />);
    fireEvent.click(await screen.findByText('Obras'));
    await waitFor(() => screen.getByText('Obra Rascunho'));
    fireEvent.click(screen.getByText('Obra Rascunho'));
    await waitFor(() => expect(api.getEpisodesBySeries).toHaveBeenCalledWith('s-draft'));
    fireEvent.click(screen.getByText('Gerenciar painéis'));
    fireEvent.click(screen.getByRole('button', { name: 'EN' }));
  }
  const enviar = (files: File[]) => {
    fireEvent.change(screen.getByTestId('portal-panels-input'), { target: { files } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar diálogos' }));
  };

  it('cada pedido sai com o indice E o _id do painel', async () => {
    vi.mocked(api.uploadPortalImagesBatch).mockResolvedValue(bunny(['https://cdn/en1.png', 'https://cdn/en2.png', 'https://cdn/en3.png']) as any);
    await abrirDialogos();
    enviar(Array.from({ length: 3 }, (_, i) => new File(['x'], `en${i + 1}.png`, { type: 'image/png' })));
    await waitFor(() => expect(api.addPortalPainelTraducao).toHaveBeenCalledTimes(3));
    expect(vi.mocked(api.addPortalPainelTraducao).mock.calls).toEqual([
      ['ep-1', 0, 'en', 'https://cdn/en1.png', 'id1'],
      ['ep-1', 1, 'en', 'https://cdn/en2.png', 'id2'],
      ['ep-1', 2, 'en', 'https://cdn/en3.png', 'id3'],
    ]);
  });

  it('o reenvio leva o _id do primeiro envio', async () => {
    vi.mocked(api.addPortalPainelTraducao).mockImplementationOnce(async () => ({ success: true, panel: { image_url: 'p1', translationLayers: [{ language: 'en', imageUrl: 'x' }] } }) as any)
      .mockImplementationOnce(async () => { throw new Error('Erro ao gravar a camada de idioma.'); })
      .mockImplementationOnce(async () => ({ success: true, panel: { image_url: 'p3', translationLayers: [{ language: 'en', imageUrl: 'x' }] } }) as any);
    vi.mocked(api.uploadPortalImagesBatch).mockResolvedValueOnce(bunny(['https://cdn/en1.png', 'https://cdn/en2.png', 'https://cdn/en3.png']) as any);
    await abrirDialogos();
    enviar(Array.from({ length: 3 }, (_, i) => new File(['x'], `en${i + 1}.png`, { type: 'image/png' })));
    await screen.findByText(/2\/3/);

    vi.mocked(api.addPortalPainelTraducao).mockClear();
    vi.mocked(api.uploadPortalImagesBatch).mockResolvedValueOnce(bunny(['https://cdn/en2-de-novo.png']) as any);
    fireEvent.click(screen.getByRole('button', { name: 'Enviar diálogos' }));
    await waitFor(() => expect(api.addPortalPainelTraducao).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.addPortalPainelTraducao).mock.calls).toEqual([['ep-1', 1, 'en', 'https://cdn/en2-de-novo.png', 'id2']]);
  });
});
