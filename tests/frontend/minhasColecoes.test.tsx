/**
 * Minhas coleções (projeto 806283): qualquer usuário cadastrado vê a própria
 * lista e cria coleção com título, descrição e capa.
 * GARANTE: lista e estado vazio; criar manda título, descrição e o arquivo da
 * capa e abre a coleção nova; sem título não cria; o erro do servidor (capa
 * recusada, limite de 50) aparece e o formulário continua preenchido.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom';

vi.mock('../../services/api', () => ({ api: { minhasColecoes: vi.fn(), criarColecao: vi.fn() } }));
import { api } from '../../services/api';
import MinhasColecoes from '../../components/Colecoes/MinhasColecoes';

beforeEach(() => { vi.clearAllMocks(); });
afterEach(cleanup);

describe('lista', () => {
  it('mostra as coleções do usuário e abre uma ao tocar', async () => {
    vi.mocked(api.minhasColecoes).mockResolvedValue([
      { _id: 'c1', title: 'Domingo', description: '', cover_image: 'https://cdn.test/a.jpg', total: 3 },
      { _id: 'c2', title: 'Sem capa', description: '', cover_image: '', total: 0 },
    ]);
    const onAbrir = vi.fn();
    render(<MinhasColecoes onClose={vi.fn()} onAbrir={onAbrir} />);
    expect(await screen.findByText('Domingo')).toBeInTheDocument();
    expect(screen.getByText('3 itens')).toBeInTheDocument();
    expect(screen.getByText('0 itens')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Sem capa'));
    expect(onAbrir).toHaveBeenCalledWith('c2');
  });

  it('sem coleção mostra o convite; voltar chama onClose', async () => {
    vi.mocked(api.minhasColecoes).mockResolvedValue([]);
    const onClose = vi.fn();
    render(<MinhasColecoes onClose={onClose} onAbrir={vi.fn()} />);
    expect(await screen.findByText('Você ainda não criou nenhuma coleção.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Voltar' }));
    expect(onClose).toHaveBeenCalled();
  });
});

describe('erro ao carregar', () => {
  it('mostra o erro SEM o convite de "você ainda não criou nenhuma" (a lista não veio, não está vazia)', async () => {
    vi.mocked(api.minhasColecoes).mockRejectedValue(new Error('rede'));
    render(<MinhasColecoes onClose={vi.fn()} onAbrir={vi.fn()} />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText('Você ainda não criou nenhuma coleção.')).not.toBeInTheDocument();
  });
});

describe('criar', () => {
  beforeEach(() => { vi.mocked(api.minhasColecoes).mockResolvedValue([]); });

  it('manda título, descrição e a capa e abre a coleção criada', async () => {
    vi.mocked(api.criarColecao).mockResolvedValue({ _id: 'nova', title: 'T', description: '', cover_image: '', total: 0 });
    const onAbrir = vi.fn();
    render(<MinhasColecoes onClose={vi.fn()} onAbrir={onAbrir} />);
    fireEvent.click(await screen.findByRole('button', { name: /Nova coleção/ }));
    fireEvent.change(screen.getByLabelText('Título'), { target: { value: 'Minha lista' } });
    fireEvent.change(screen.getByLabelText('Descrição (opcional)'), { target: { value: 'Para ler' } });
    const capa = new File(['x'], 'capa.jpg', { type: 'image/jpeg' });
    fireEvent.change(screen.getByLabelText('Capa'), { target: { files: [capa] } });
    fireEvent.click(screen.getByRole('button', { name: 'Criar coleção' }));
    await waitFor(() => expect(api.criarColecao).toHaveBeenCalledWith({ title: 'Minha lista', description: 'Para ler', capa }));
    await waitFor(() => expect(onAbrir).toHaveBeenCalledWith('nova'));
  });

  it('sem título o botão fica desligado e nada é enviado', async () => {
    render(<MinhasColecoes onClose={vi.fn()} onAbrir={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /Nova coleção/ }));
    expect(screen.getByRole('button', { name: 'Criar coleção' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Título'), { target: { value: '   ' } });
    expect(screen.getByRole('button', { name: 'Criar coleção' })).toBeDisabled();
    expect(api.criarColecao).not.toHaveBeenCalled();
  });

  it('erro do servidor aparece e o que foi digitado fica', async () => {
    vi.mocked(api.criarColecao).mockRejectedValue(new Error('A capa pode ter no máximo 5 MB.'));
    const onAbrir = vi.fn();
    render(<MinhasColecoes onClose={vi.fn()} onAbrir={onAbrir} />);
    fireEvent.click(await screen.findByRole('button', { name: /Nova coleção/ }));
    fireEvent.change(screen.getByLabelText('Título'), { target: { value: 'Minha lista' } });
    fireEvent.click(screen.getByRole('button', { name: 'Criar coleção' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('A capa pode ter no máximo 5 MB.');
    expect(screen.getByLabelText('Título')).toHaveValue('Minha lista');
    expect(onAbrir).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Criar coleção' })).not.toBeDisabled();
  });
});
