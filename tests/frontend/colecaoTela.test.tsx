/**
 * Tela da coleção (projeto 806283 da 99).
 *
 * GARANTE: o visitante vê capa, título, criador e a lista, sem nenhum controle
 * de dono; o item pago mostra o cadeado e tocar nele só avisa o App (quem abre
 * é o fluxo normal da obra: a tela nunca busca mídia); só o DONO vê editar,
 * subir, descer, tirar e apagar, e cada um chama a API certa; item que saiu do
 * ar aparece como indisponível só para o dono; o seletor adiciona obra inteira
 * e capítulo de obras diferentes; link copiado; coleção inexistente.
 * NÃO GARANTE: o servidor (tests/backend/colecoes.test.js) nem a fiação no App
 * (tests/frontend/colecoesApp.test.tsx).
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import '@testing-library/jest-dom';

vi.mock('../../services/api', () => ({
  api: {
    getColecao: vi.fn(),
    atualizarColecao: vi.fn(),
    tirarCapaDaColecao: vi.fn(),
    excluirColecao: vi.fn(),
    reordenarColecao: vi.fn(),
    tirarItemDaColecao: vi.fn(),
    adicionarItemNaColecao: vi.fn(),
    searchContent: vi.fn(),
    getEpisodesBySeries: vi.fn(),
    // O que NÃO pode ser chamado por esta tela: mídia do capítulo.
    getEpisode: vi.fn(),
    getSeriesContent: vi.fn(),
    getSignedVideoUrl: vi.fn(),
  },
}));

import { api } from '../../services/api';
import ColecaoTela from '../../components/Colecoes/ColecaoTela';

const ID = '68b1f0a2c9d4e51234567890';
const user: any = { id: 'u1', nome: 'Leitor', email: 'a@b.c', isPremium: false, role: 'user' };

const itemLivre = { _id: 'i1', tipo: 'obra', seriesId: 's1', contentType: 'hiqua', obra: { title: 'Lua Vermelha', cover_image: 'https://cdn.test/lua.jpg' }, capitulo: null, pago: false };
const itemPago = { _id: 'i2', tipo: 'capitulo', seriesId: 's2', contentType: 'vcine', obra: { title: 'Mar Aberto', cover_image: '' }, capitulo: { _id: 'e9', title: 'A travessia', numero: 9, capa: 'https://cdn.test/e9.jpg' }, pago: true };
const itemQuebrado = { _id: 'i3', tipo: 'obra', indisponivel: true };

function colecao(extra: any = {}) {
  return {
    _id: ID, title: 'Para ler à noite', description: 'Minhas escolhas', cover_image: 'https://cdn.test/capa.jpg',
    criador: { nome: 'Vin Dias', avatar: '' }, ehDono: false, itens: [itemLivre, itemPago], ...extra,
  };
}

const props = () => ({ colecaoId: ID, user, onClose: vi.fn(), onAbrirItem: vi.fn(), onEntrar: vi.fn(), onApagada: vi.fn() });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.getColecao).mockResolvedValue(colecao() as any);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('quem só olha (visitante ou outro usuário)', () => {
  it('vê título, criador, descrição e os itens, sem controle de dono', async () => {
    render(<ColecaoTela {...props()} user={null} />);
    expect(await screen.findByText('Para ler à noite')).toBeInTheDocument();
    expect(screen.getByText(/Vin Dias/)).toBeInTheDocument();
    expect(screen.getByText('Minhas escolhas')).toBeInTheDocument();
    expect(screen.getByText('Lua Vermelha')).toBeInTheDocument();
    expect(screen.getByText('A travessia')).toBeInTheDocument();
    expect(screen.getByText(/Mar Aberto · Capítulo 9/)).toBeInTheDocument();
    for (const nome of ['Editar', 'Subir', 'Descer', 'Tirar da coleção', 'Apagar coleção', 'Adicionar obra ou capítulo']) {
      expect(screen.queryByRole('button', { name: new RegExp(nome) })).not.toBeInTheDocument();
    }
    expect(screen.getByRole('button', { name: 'Compartilhar' })).toBeInTheDocument();
  });

  it('logado que não é o dono também não vê controle de dono', async () => {
    render(<ColecaoTela {...props()} />);
    await screen.findByText('Para ler à noite');
    expect(screen.queryByRole('button', { name: /Editar/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Subir' })).not.toBeInTheDocument();
  });

  it('o visitante tem o botão de entrar; quem tem conta não', async () => {
    const p = props();
    const { unmount } = render(<ColecaoTela {...p} user={null} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Entrar ou criar conta' }));
    expect(p.onEntrar).toHaveBeenCalledTimes(1);
    unmount();
    render(<ColecaoTela {...props()} />);
    await screen.findByText('Para ler à noite');
    expect(screen.queryByRole('button', { name: 'Entrar ou criar conta' })).not.toBeInTheDocument();
  });

  it('item pago mostra o selo Premium; tocar só avisa o App, e a tela nunca busca capítulo, vídeo ou painel', async () => {
    const p = props();
    render(<ColecaoTela {...p} user={null} />);
    await screen.findByText('A travessia');
    expect(screen.getByText('PREMIUM')).toBeInTheDocument();
    expect(screen.getAllByText('PREMIUM')).toHaveLength(1); // o item livre não tem selo
    fireEvent.click(screen.getByText('A travessia'));
    expect(p.onAbrirItem).toHaveBeenCalledWith(expect.objectContaining({ _id: 'i2', seriesId: 's2', contentType: 'vcine', capitulo: expect.objectContaining({ _id: 'e9' }) }));
    expect(api.getEpisode).not.toHaveBeenCalled();
    expect(api.getSeriesContent).not.toHaveBeenCalled();
    expect(api.getSignedVideoUrl).not.toHaveBeenCalled();
    expect(api.getColecao).toHaveBeenCalledTimes(1);
  });

  it('coleção sem itens avisa; coleção que não existe e erro de rede têm mensagem própria', async () => {
    vi.mocked(api.getColecao).mockResolvedValueOnce(colecao({ itens: [] }) as any);
    const { unmount } = render(<ColecaoTela {...props()} />);
    expect(await screen.findByText(/ainda não tem itens/)).toBeInTheDocument();
    unmount();

    vi.mocked(api.getColecao).mockRejectedValueOnce(Object.assign(new Error('x'), { status: 404 }));
    const r2 = render(<ColecaoTela {...props()} />);
    expect(await screen.findByText('Coleção não encontrada.')).toBeInTheDocument();
    r2.unmount();

    vi.mocked(api.getColecao).mockRejectedValueOnce(new Error('rede'));
    render(<ColecaoTela {...props()} />);
    expect(await screen.findByText('Não foi possível carregar a coleção.')).toBeInTheDocument();
  });

  it('compartilhar copia o link único (www) quando o aparelho não tem o menu de compartilhar', async () => {
    const escrever = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: escrever }, configurable: true });
    Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
    render(<ColecaoTela {...props()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Compartilhar' }));
    await waitFor(() => expect(escrever).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`/colecao/${ID}$`))));
    expect(await screen.findByText('Link copiado')).toBeInTheDocument();
  });
});

describe('link compartilhado com a versão', () => {
  it('compartilhar copia o link com ?v=<versao> e o link muda quando a coleção muda', async () => {
    const escrever = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: escrever }, configurable: true });
    Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
    vi.mocked(api.getColecao).mockResolvedValue(colecao({ versao: '1766500000000' }) as any);
    const { unmount } = render(<ColecaoTela {...props()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Compartilhar' }));
    await waitFor(() => expect(escrever).toHaveBeenCalledTimes(1));
    expect(escrever.mock.calls[0][0]).toMatch(new RegExp(`/colecao/${ID}\\?v=1766500000000$`));
    unmount();

    vi.mocked(api.getColecao).mockResolvedValue(colecao({ versao: '1766509999999' }) as any);
    render(<ColecaoTela {...props()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Compartilhar' }));
    await waitFor(() => expect(escrever).toHaveBeenCalledTimes(2));
    expect(escrever.mock.calls[1][0]).toMatch(/\?v=1766509999999$/);
  });
});

describe('o dono', () => {
  beforeEach(() => {
    vi.mocked(api.getColecao).mockResolvedValue(colecao({ ehDono: true, itens: [itemLivre, itemPago, itemQuebrado] }) as any);
  });

  it('vê o que saiu do ar como indisponível, sem título, e consegue tirar', async () => {
    render(<ColecaoTela {...props()} />);
    expect(await screen.findByText(/Indisponível: a obra ou o capítulo saiu do ar/)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Tirar da coleção' })[2]);
    await waitFor(() => expect(api.tirarItemDaColecao).toHaveBeenCalledWith(ID, 'i3'));
  });

  it('reordena: descer o primeiro manda a ordem nova ao servidor; o primeiro não sobe e o último não desce', async () => {
    render(<ColecaoTela {...props()} />);
    await screen.findByText('Lua Vermelha');
    const subir = screen.getAllByRole('button', { name: 'Subir' });
    const descer = screen.getAllByRole('button', { name: 'Descer' });
    expect(subir[0]).toBeDisabled();
    expect(descer[2]).toBeDisabled();
    fireEvent.click(descer[0]);
    await waitFor(() => expect(api.reordenarColecao).toHaveBeenCalledWith(ID, ['i2', 'i1', 'i3']));
    fireEvent.click(screen.getAllByRole('button', { name: 'Subir' })[2]);
    await waitFor(() => expect(api.reordenarColecao).toHaveBeenLastCalledWith(ID, ['i1', 'i3', 'i2']));
  });

  it('edita título, descrição e capa (multipart) e recarrega', async () => {
    render(<ColecaoTela {...props()} />);
    fireEvent.click(await screen.findByRole('button', { name: /Editar/ }));
    fireEvent.change(screen.getByLabelText('Título'), { target: { value: 'Novo nome' } });
    fireEvent.change(screen.getByLabelText('Descrição (opcional)'), { target: { value: 'Nova descrição' } });
    const arquivo = new File(['x'], 'capa.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText('Capa'), { target: { files: [arquivo] } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(api.atualizarColecao).toHaveBeenCalledWith(ID, { title: 'Novo nome', description: 'Nova descrição', capa: arquivo }));
    await waitFor(() => expect(api.getColecao).toHaveBeenCalledTimes(2));
  });

  it('título vazio não salva; o erro do servidor (capa inválida) aparece', async () => {
    vi.mocked(api.atualizarColecao).mockRejectedValueOnce(new Error('Envie uma imagem JPG, PNG ou WebP válida.'));
    render(<ColecaoTela {...props()} />);
    fireEvent.click(await screen.findByRole('button', { name: /Editar/ }));
    fireEvent.change(screen.getByLabelText('Título'), { target: { value: '  ' } });
    expect(screen.getByRole('button', { name: 'Salvar' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Título'), { target: { value: 'Ok' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(await screen.findByText('Envie uma imagem JPG, PNG ou WebP válida.')).toBeInTheDocument();
  });

  it('tira a capa', async () => {
    render(<ColecaoTela {...props()} />);
    fireEvent.click(await screen.findByRole('button', { name: /Editar/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Tirar capa' }));
    await waitFor(() => expect(api.tirarCapaDaColecao).toHaveBeenCalledWith(ID));
  });

  it('apaga só depois de confirmar', async () => {
    const p = props();
    const confirmar = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<ColecaoTela {...p} />);
    fireEvent.click(await screen.findByRole('button', { name: /Editar/ }));
    fireEvent.click(screen.getByRole('button', { name: /Apagar coleção/ }));
    expect(api.excluirColecao).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Apagar coleção/ }));
    await waitFor(() => expect(api.excluirColecao).toHaveBeenCalledWith(ID));
    await waitFor(() => expect(p.onApagada).toHaveBeenCalled());
    expect(confirmar).toHaveBeenCalledTimes(2);
  });

  it('adiciona obra inteira e capítulo de outra obra pelo seletor', async () => {
    vi.mocked(api.searchContent).mockResolvedValue({
      series: [{ _id: 'sA', title: 'Obra A', cover_image: '' }],
      episodes: [{ _id: 'eB', title: 'Capítulo solto', episode_number: 4, seriesId: 'sB', seriesTitle: 'Obra B' }],
    } as any);
    vi.mocked(api.getEpisodesBySeries).mockResolvedValue([
      { _id: 'eA1', title: 'Primeiro', episode_number: 1, status: 'published' },
      { _id: 'eA2', title: 'Rascunho', episode_number: 2, status: 'draft' },
    ] as any);
    render(<ColecaoTela {...props()} />);
    fireEvent.click(await screen.findByRole('button', { name: /Adicionar obra ou capítulo/ }));
    fireEvent.change(await screen.findByLabelText('Buscar obra ou capítulo'), { target: { value: 'obra' } });

    fireEvent.click(await screen.findByRole('button', { name: 'Obra inteira' }));
    await waitFor(() => expect(api.adicionarItemNaColecao).toHaveBeenCalledWith(ID, { tipo: 'obra', seriesId: 'sA' }));
    expect(await screen.findByText('Adicionado')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Capítulo' }));
    await waitFor(() => expect(api.adicionarItemNaColecao).toHaveBeenCalledWith(ID, { tipo: 'capitulo', seriesId: 'sB', episodeId: 'eB' }));

    fireEvent.click(screen.getByRole('button', { name: 'Ver capítulos' }));
    expect(await screen.findByText(/Primeiro/)).toBeInTheDocument();
    expect(screen.queryByText(/Rascunho/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar' }));
    await waitFor(() => expect(api.adicionarItemNaColecao).toHaveBeenCalledWith(ID, { tipo: 'capitulo', seriesId: 'sA', episodeId: 'eA1' }));
    expect(api.adicionarItemNaColecao).toHaveBeenCalledTimes(3);
    // a coleção atrás foi recarregada a cada item
    expect(vi.mocked(api.getColecao).mock.calls.length).toBeGreaterThanOrEqual(4);
  });

  it('item que já estava na coleção vira "Adicionado" em vez de erro; outro erro aparece', async () => {
    vi.mocked(api.searchContent).mockResolvedValue({ series: [{ _id: 'sA', title: 'Obra A' }, { _id: 'sZ', title: 'Obra Z' }], episodes: [] } as any);
    vi.mocked(api.adicionarItemNaColecao)
      // Pelo CÓDIGO, não pelo texto: a mensagem aqui nem contém "já está".
      .mockRejectedValueOnce(Object.assign(new Error('Mensagem qualquer do servidor.'), { status: 409, code: 'item_ja_na_colecao' }))
      .mockRejectedValueOnce(Object.assign(new Error('A coleção chegou a 200 itens.'), { status: 409, code: 'colecao_cheia' }));
    render(<ColecaoTela {...props()} />);
    fireEvent.click(await screen.findByRole('button', { name: /Adicionar obra ou capítulo/ }));
    fireEvent.change(await screen.findByLabelText('Buscar obra ou capítulo'), { target: { value: 'obra' } });
    const botoes = await screen.findAllByRole('button', { name: 'Obra inteira' });
    fireEvent.click(botoes[0]);
    expect(await screen.findByText('Adicionado')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Obra inteira' })[1]);
    expect(await screen.findByRole('alert')).toHaveTextContent('A coleção chegou a 200 itens.');
  });
  it('um 409 com a mensagem "já está" mas SEM o código não vira "Adicionado" (a regra é o código, não o texto)', async () => {
    vi.mocked(api.searchContent).mockResolvedValue({ series: [{ _id: 'sA', title: 'Obra A' }], episodes: [] } as any);
    vi.mocked(api.adicionarItemNaColecao).mockRejectedValueOnce(Object.assign(new Error('Este item já está na coleção.'), { status: 409 }));
    render(<ColecaoTela {...props()} />);
    fireEvent.click(await screen.findByRole('button', { name: /Adicionar obra ou capítulo/ }));
    fireEvent.change(await screen.findByLabelText('Buscar obra ou capítulo'), { target: { value: 'obra' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Obra inteira' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Este item já está na coleção.');
    expect(screen.queryByText('Adicionado')).not.toBeInTheDocument();
  });

  it('busca que falha mostra o erro (sem estourar) e a seguinte volta a funcionar', async () => {
    vi.mocked(api.searchContent).mockRejectedValueOnce(new Error('rede'));
    vi.mocked(api.searchContent).mockResolvedValueOnce({ series: [{ _id: 'sA', title: 'Obra A' }], episodes: [] } as any);
    render(<ColecaoTela {...props()} />);
    fireEvent.click(await screen.findByRole('button', { name: /Adicionar obra ou capítulo/ }));
    const campo = await screen.findByLabelText('Buscar obra ou capítulo');
    fireEvent.change(campo, { target: { value: 'obra' } });
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    fireEvent.change(campo, { target: { value: 'obra a' } });
    expect(await screen.findByText('Obra A')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('resposta fora de ordem: a busca antiga que chega DEPOIS não sobrescreve a atual', async () => {
    let resolverLenta: (v: any) => void = () => {};
    vi.mocked(api.searchContent).mockImplementation((q: string) => {
      if (q === 'lu') return new Promise(res => { resolverLenta = res; }) as any;
      return Promise.resolve({ series: [{ _id: 'sNova', title: 'Lua Nova' }], episodes: [] }) as any;
    });
    render(<ColecaoTela {...props()} />);
    fireEvent.click(await screen.findByRole('button', { name: /Adicionar obra ou capítulo/ }));
    const campo = await screen.findByLabelText('Buscar obra ou capítulo');
    fireEvent.change(campo, { target: { value: 'lu' } });
    await waitFor(() => expect(api.searchContent).toHaveBeenCalledWith('lu'));
    fireEvent.change(campo, { target: { value: 'lua nova' } });
    expect(await screen.findByText('Lua Nova')).toBeInTheDocument();
    await act(async () => { resolverLenta({ series: [{ _id: 'sVelha', title: 'Luz Velha' }], episodes: [] }); });
    expect(screen.queryByText('Luz Velha')).not.toBeInTheDocument();
    expect(screen.getByText('Lua Nova')).toBeInTheDocument();
  });

  it('o diálogo é modal e acessível: aria-modal, foco no campo, Escape fecha e o foco volta ao botão que abriu', async () => {
    render(<ColecaoTela {...props()} />);
    const abrir = await screen.findByRole('button', { name: /Adicionar obra ou capítulo/ });
    abrir.focus();
    fireEvent.click(abrir);
    const dialogo = await screen.findByRole('dialog');
    expect(dialogo).toHaveAttribute('aria-modal', 'true');
    const campo = screen.getByLabelText('Buscar obra ou capítulo');
    await waitFor(() => expect(campo).toHaveFocus());
    fireEvent.keyDown(dialogo, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(abrir).toHaveFocus();
  });

  it('reordenar sobre lista que mudou (código colecao_mudou): avisa que atualizou e recarrega', async () => {
    vi.mocked(api.reordenarColecao).mockRejectedValueOnce(Object.assign(new Error('qualquer'), { status: 409, code: 'colecao_mudou' }));
    render(<ColecaoTela {...props()} />);
    await screen.findByText('Lua Vermelha');
    const antes = vi.mocked(api.getColecao).mock.calls.length;
    fireEvent.click(screen.getAllByRole('button', { name: 'Descer' })[0]);
    expect(await screen.findByText(/mudou em outro lugar/)).toBeInTheDocument();
    await waitFor(() => expect(vi.mocked(api.getColecao).mock.calls.length).toBe(antes + 1));
  });
});
