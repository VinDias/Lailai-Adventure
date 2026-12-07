/**
 * Fase 7, frente C: o Bilhete de Cinema NAO e vendido dentro do app da Play.
 *
 * A regra da loja: conteudo digital comprado dentro do app tem de passar pelo
 * Play Billing; mandar o leitor do app para o checkout do Stripe (ou para o
 * site pagar) e motivo de remocao. A decisao do cliente tambem era "bilhete
 * so no site". O app e o mesmo codigo do site (TWA), entao quem separa e
 * utils/appAndroid.ts.
 *
 * O QUE GARANTE
 * - dentro do app, a tela de bloqueio nao tem o botao do bilhete nem o preco
 *   e mostra um texto neutro (sem mandar comprar fora, sem site, sem valor);
 * - mesmo que alguem chame a API de dentro do app, nenhuma requisicao de
 *   checkout sai;
 * - no navegador comum o bilhete continua sendo oferecido.
 * O QUE NAO GARANTE: o servidor nao tem sinal confiavel de "veio do app" (o
 * referrer so existe no navegador), entao nao ha recusa no backend.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';

vi.mock('../../config/api', () => ({ default: 'http://localhost:3000' }));
vi.mock('../../services/api', () => ({ api: { criarSessaoBilhete: vi.fn() } }));
import ConteudoBloqueado from '../../components/ConteudoBloqueado';

const PREFIXO = 'android-app://com.lorflux.twa';
const OBRA = { title: 'Obra Fechada', cover_image: 'https://cdn.example/c.jpg', bilhete: { seriesId: 'serie-9', priceCents: 650 } };

function definirReferrer(valor: string) {
  Object.defineProperty(document, 'referrer', { value: valor, configurable: true });
}

beforeEach(() => { sessionStorage.clear(); definirReferrer(''); });
afterEach(() => { sessionStorage.clear(); definirReferrer(''); });

const abrir = () =>
  render(<ConteudoBloqueado motivo="assinatura_necessaria" obra={OBRA} onCriarConta={vi.fn()} onAssinar={vi.fn()} onClose={vi.fn()} />);

describe('bilhete dentro do app da Play', () => {
  it('nao mostra o botao nem o preco; mostra texto neutro e mantem o convite a assinar', () => {
    definirReferrer(`${PREFIXO}/`);
    const { container } = abrir();
    expect(screen.queryByTestId('bilhete-comprar')).toBeNull();
    expect(container.textContent).not.toMatch(/R\$|6,50|comprar|buy|site|navegador|browser|lorflux\.com/i);
    expect(screen.getByTestId('bilhete-indisponivel-no-app')).toBeInTheDocument();
    expect(screen.getByText('Quero assinar')).toBeInTheDocument();
  });

  it('recarregou dentro do app (referrer sumiu, sessao lembra): continua sem o botao', () => {
    definirReferrer(`${PREFIXO}/`);
    abrir().unmount();
    definirReferrer('');
    abrir();
    expect(screen.queryByTestId('bilhete-comprar')).toBeNull();
  });

  it('no navegador comum o botao continua la', () => {
    abrir();
    expect(screen.getByTestId('bilhete-comprar')).toBeInTheDocument();
    expect(screen.queryByTestId('bilhete-indisponivel-no-app')).toBeNull();
  });
});

describe('api.criarSessaoBilhete dentro do app', () => {
  let api: any;
  beforeEach(async () => {
    vi.resetModules();
    vi.doUnmock('../../services/api');
    api = (await vi.importActual<any>('../../services/api')).api;
    api.accessToken = 'tok';
    api.isOffline = false;
  });
  afterEach(() => vi.unstubAllGlobals());

  it('recusa antes de qualquer requisicao', async () => {
    definirReferrer(`${PREFIXO}/`);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(api.criarSessaoBilhete('serie-9')).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
