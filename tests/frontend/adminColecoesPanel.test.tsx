/**
 * Moderação das coleções no painel admin (projeto 806283): o administrador
 * acha a coleção e tira a capa imprópria ou apaga a coleção, sempre depois de
 * confirmar. GARANTE a lista com busca, os dois botões chamando a API certa,
 * a confirmação (cancelar não faz nada) e que coleção sem capa não oferece "Tirar capa".
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom';

vi.mock('../../services/api', () => ({
  api: { adminColecoes: vi.fn(), adminTirarCapaDaColecao: vi.fn(), adminExcluirColecao: vi.fn() },
}));
import { api } from '../../services/api';
import ColecoesPanel from '../../components/Admin/ColecoesPanel';

const linhas = [
  { _id: 'c1', title: 'Com capa', description: 'x', cover_image: 'https://cdn.test/a.jpg', total: 2, criador: 'Ana', createdAt: '2026-12-19T10:00:00Z' },
  { _id: 'c2', title: 'Sem capa', description: '', cover_image: '', total: 0, criador: 'Beto', createdAt: '2026-12-19T11:00:00Z' },
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.adminColecoes).mockResolvedValue({ itens: linhas, pagina: 1, temMais: false });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('ColecoesPanel', () => {
  it('lista as coleções com criador; "Tirar capa" só onde há capa', async () => {
    render(<ColecoesPanel />);
    expect(await screen.findByText('Com capa')).toBeInTheDocument();
    expect(screen.getByText(/por Ana/)).toBeInTheDocument();
    expect(screen.getByText(/por Beto/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Tirar capa' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Apagar coleção' })).toHaveLength(2);
  });

  it('tira a capa depois de confirmar; cancelar não faz nada', async () => {
    vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<ColecoesPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Tirar capa' }));
    expect(api.adminTirarCapaDaColecao).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Tirar capa' }));
    await waitFor(() => expect(api.adminTirarCapaDaColecao).toHaveBeenCalledWith('c1'));
  });

  it('apaga a coleção depois de confirmar', async () => {
    vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<ColecoesPanel />);
    const botoes = await screen.findAllByRole('button', { name: 'Apagar coleção' });
    fireEvent.click(botoes[1]);
    expect(api.adminExcluirColecao).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole('button', { name: 'Apagar coleção' })[1]);
    await waitFor(() => expect(api.adminExcluirColecao).toHaveBeenCalledWith('c2'));
  });

  it('mostra o aviso quando a busca pelo criador foi cortada', async () => {
    vi.mocked(api.adminColecoes).mockResolvedValue({ itens: linhas, pagina: 1, temMais: false, aviso: 'Muitas pessoas com esse nome: digite mais letras.' } as any);
    render(<ColecoesPanel />);
    expect(await screen.findByRole('status')).toHaveTextContent('Muitas pessoas com esse nome');
  });

  it('a busca pelo título volta à primeira página; o erro da API aparece', async () => {
    render(<ColecoesPanel />);
    await screen.findByText('Com capa');
    vi.mocked(api.adminColecoes).mockRejectedValueOnce(new Error('Falhou'));
    fireEvent.change(screen.getByLabelText('Buscar coleção pelo título'), { target: { value: 'capa' } });
    await waitFor(() => expect(api.adminColecoes).toHaveBeenCalledWith('capa', 1));
    expect(await screen.findByRole('alert')).toHaveTextContent('Falhou');
  });
});
