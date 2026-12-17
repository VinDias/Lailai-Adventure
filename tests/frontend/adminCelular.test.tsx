/**
 * Regressão (13/12/2026, conferência do painel admin em 360 e 390 px): o painel
 * admin não servia no celular. O menu lateral tinha 256 px fixos (`w-64`) e o
 * painel `p-12` (48 px de cada lado): em 360 px sobravam 104 px de largura (134
 * em 390), a Fila de Aprovação ficava com 0 px de largura no "antes e depois"
 * da edição, as janelas (`p-10`) comiam 80 px dos 360 e, no Meu Estúdio, a aba
 * Mensagens terminava em 379 px e a página rolava para o lado.
 *
 * O conserto é só de classes do Tailwind, sem biblioteca nova: abaixo de `md`
 * (768 px) o menu vira uma faixa no topo, com os rótulos rolando para o lado;
 * do tablet para cima segue a lateral de sempre. Cartões, linhas e janelas
 * usam `sm:` (640 px) para voltar ao que eram.
 *
 * O QUE ESTES TESTES GARANTEM: as classes que decidem o layout do celular estão
 * nos componentes, e nenhuma classe "só de computador" (`w-64`, `p-12`, `p-10`,
 * `border-r`, `mt-auto`...) voltou solta, sem o prefixo que a limita ao tablet
 * para cima. jsdom não mede tela (não existe largura de 360 px aqui): este é o
 * mesmo recurso de `linha do idioma no celular`, em midiaPorIdioma.test.tsx.
 *
 * O QUE NÃO GARANTEM: a medida em pixels. Ela é feita no Chromium do Playwright
 * (capturas em docs/fase8-capturas-2026-12-13/admin-celular, antes e depois,
 * em 360, 390, 768 e 1280 px), fora da suíte.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom';

vi.mock('../../services/api', () => ({
  api: {
    // AdminDashboard: carga e contagens do menu
    getAdminContent: vi.fn(),
    getAdminStats: vi.fn(),
    listChannels: vi.fn(),
    getAdminAprovacoes: vi.fn(),
    getAdminCuradoria: vi.fn(),
    getAds: vi.fn(),
    getAdsReport: vi.fn(),
    getAdminUsers: vi.fn(),
    // Fila de Aprovação
    aprovarSerieAdmin: vi.fn(),
    aprovarEpisodioAdmin: vi.fn(),
    devolverAprovacao: vi.fn(),
    // Curadoria
    curadoriaAprovar: vi.fn(),
    curadoriaReclassificar: vi.fn(),
    curadoriaSolicitarCorrecao: vi.fn(),
    curadoriaRemover: vi.fn(),
    // Canais
    createChannel: vi.fn(),
    getChannel: vi.fn(),
    updateChannelAdmin: vi.fn(),
    desativarCanal: vi.fn(),
    reativarCanal: vi.fn(),
    getAdminMensagensCanal: vi.fn(),
    sendAdminMensagem: vi.fn(),
    // Royalties
    getRoyaltyReport: vi.fn(),
    getRoyaltyPeriods: vi.fn(),
    closeRoyaltyPeriod: vi.fn(),
    verifyRoyaltyIntegrity: vi.fn(),
    downloadRoyaltyCsv: vi.fn(),
    // Meu Estúdio
    getMeuEstudio: vi.fn(),
    getPortalResumo: vi.fn(),
    getPortalSeries: vi.fn(),
    getPortalMensagens: vi.fn(),
    getEpisodesBySeries: vi.fn(),
  },
}));

import { api } from '../../services/api';
import AdminDashboard from '../../components/Admin/AdminDashboard';
import AprovacoesPanel from '../../components/Admin/AprovacoesPanel';
import CuradoriaPanel from '../../components/Admin/CuradoriaPanel';
import CanaisPanel from '../../components/Admin/CanaisPanel';
import RoyaltiesPanel from '../../components/Admin/RoyaltiesPanel';
import PortalEstudio from '../../components/PortalEstudio';
import { ViewMode } from '../../types';

const noop = () => {};

const edicaoDeObra = {
  tipo: 'edicao', alvo: 'obra', id: 'o1', title: 'Obra no ar', cover_image: 'https://cdn.teste/capa.jpg',
  canal: { id: 'c1', name: 'Canal Um' }, submittedAt: '2026-12-12T10:00:00.000Z',
  mudancas: [
    { campo: 'title', antes: 'Título de antes', depois: 'Título de depois' },
    { campo: 'capa', antes: 'https://cdn.teste/capa-velha.jpg', depois: 'https://cdn.teste/capa-nova.jpg' },
  ],
};
const serieNova = {
  tipo: 'series', id: 's1', title: 'Obra nova', description: 'Uma obra nova', cover_image: 'https://cdn.teste/s1.jpg',
  content_rating_sugerida: 'teen', genre: 'Aventura', tags: [], canal: { id: 'c1', name: 'Canal Um' }, submittedAt: '2026-12-11T10:00:00.000Z',
};

const casoDaCuradoria = {
  casoId: 'k1', status: 'aberto', prioridade: 'normal', abertoEm: '2026-12-12T12:00:00.000Z',
  obra: { id: 's9', title: 'Obra sinalizada', cover_image: null, content_type: 'hiqua', content_rating: 'young', tags: [], isPublished: true },
  canal: { id: 'ch1', name: 'Canal Um' }, canalId: 'ch1',
  gatilho: { tipo: 'pequena', S: 23, V: 41, limiar: 20 }, resumoMotivos: { spam_ou_enganoso: 21, outro: 2 },
  contagem: { S: 23, S_grave: 0, V: 41, limiar: 20, semConsumo: 4, contasRecentes: 3, ipsDistintos: 19 },
  descricoes: [], thread: [], avisoArtista: 'enviado', decisao: null, motivoDecisao: null, observacao: null,
  decididoPor: null, decisaoEm: null, sinalizacoesAbusivas: false,
};

const anuncio = {
  _id: 'ad1', title: 'Promo de fim de ano', advertiser: 'Livraria Horizonte', image_url: 'https://cdn.teste/ad.jpg',
  link_url: 'https://loja.teste', isActive: true, impressions: 3, clicks: 1, tipo: 'terceiro',
};
const relatorioDeAnuncios = {
  terceiros: { impressions: 2, clicks: 0, ctr: 0, anuncios: [{ adId: 'ad1', title: 'Promo de fim de ano', advertiser: 'Livraria Horizonte', impressions: 2, clicks: 0, ctr: 0 }] },
  promocao: { impressions: 0, clicks: 0, ctr: 0, anuncios: [] },
};

const relatorioDeRoyalties = {
  period: '2026-12', channels: [], totalPoints: 0, adImpressions: 0, premiumUsers: 0, cpm: 0, perSub: 0,
  grossRevenue: 0, authorShare: 0.6, poolSuggested: 0, closedPeriod: null,
  superReader: { porCanal: [], totalAutorCents: 0, totalPlataformaCents: 0, totalApoios: 0 },
  adsense: { receitaCents: 100, autorCents: 60, plataformaCents: 40, authorShare: 0.6, porCanal: [{ channelId: 'c1', channelName: 'Canal Um', share: 1, autorCents: 60 }] },
  bilhete: { porCanal: [], totalAutorCents: 0, totalPlataformaCents: 0, totalCompras: 0 },
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.getAdminContent).mockResolvedValue({ series: [] } as any);
  vi.mocked(api.getAdminStats).mockResolvedValue({} as any);
  vi.mocked(api.listChannels).mockResolvedValue([{ _id: 'c1', name: 'Canal do Vin', ownerId: 'u1', isActive: true }] as any);
  vi.mocked(api.getAdminAprovacoes).mockResolvedValue({ itens: [] } as any);
  vi.mocked(api.getAdminCuradoria).mockResolvedValue({ casos: [], total: 0, graves: 0 } as any);
  vi.mocked(api.getAds).mockResolvedValue([anuncio] as any);
  vi.mocked(api.getAdsReport).mockResolvedValue(relatorioDeAnuncios as any);
  vi.mocked(api.getAdminUsers).mockResolvedValue({
    users: [{ _id: 'u1', nome: 'Beatriz Nogueira', email: 'beatriz@lorflux.local', role: 'user', isPremium: true, isActive: true }],
    total: 1, pages: 1, page: 1,
  } as any);
  vi.mocked(api.getRoyaltyReport).mockResolvedValue(relatorioDeRoyalties as any);
  vi.mocked(api.getRoyaltyPeriods).mockResolvedValue([]);
  vi.mocked(api.getChannel).mockResolvedValue({ _id: 'c1', name: 'Canal do Vin', isActive: true, ownerId: { _id: 'u1', nome: 'Vin' } } as any);
  vi.mocked(api.getAdminMensagensCanal).mockResolvedValue({ canalId: 'c1', threads: [] } as any);
  vi.mocked(api.getMeuEstudio).mockResolvedValue({ canais: [{ channelId: 'c1', name: 'Canal Um', avatar: null, obras: 1, pendentes: 0, mensagensNaoLidas: 0 }] } as any);
  vi.mocked(api.getPortalResumo).mockResolvedValue({
    period: '2026-12', status: 'aberto', canais: [], superReader: { porCanal: [] }, periodosFechadosDisponiveis: [],
  } as any);
  vi.mocked(api.getPortalSeries).mockResolvedValue({ series: [] } as any);
  vi.mocked(api.getPortalMensagens).mockResolvedValue({ canalId: 'c1', mensagens: [] } as any);
  vi.mocked(api.getEpisodesBySeries).mockResolvedValue([]);
});
afterEach(() => cleanup());

const abrirPainel = async (sub: ViewMode = ViewMode.ADMIN_DASHBOARD) => {
  const montado = render(<AdminDashboard onLogout={noop} currentSubView={sub} setSubView={noop} />);
  await waitFor(() => expect(api.getAdminAprovacoes).toHaveBeenCalled());
  await screen.findByText('Aprovações');
  return montado;
};

// ═══════════════════════════════════════════════════════════════════════════
describe('painel admin no celular: o menu vira uma faixa no topo', () => {
  it('abaixo de 768 px o menu fica em cima e o painel usa a largura toda; do tablet para cima volta a lateral de 256 px', async () => {
    const { container } = await abrirPainel();
    const menu = container.querySelector('aside') as HTMLElement;
    const raiz = menu.parentElement as HTMLElement;
    const painel = container.querySelector('main') as HTMLElement;

    // Coluna no celular, lado a lado do tablet para cima.
    expect(raiz).toHaveClass('flex-col', 'md:flex-row');
    // 256 px de menu só com `md:`: o `w-64` solto deixava 104 px para o painel em 360 px.
    expect(menu).toHaveClass('md:w-64', 'md:border-r', 'md:p-6', 'shrink-0');
    for (const solta of ['w-64', 'border-r', 'p-6']) expect(menu).not.toHaveClass(solta);
    // O painel: 16 px de cada lado no celular, os 48 px de sempre do tablet para cima.
    expect(painel).toHaveClass('p-4', 'md:p-12');
    expect(painel).not.toHaveClass('p-12');
  });

  it('os rótulos e o Sair rolam para o lado dentro da faixa, sem quebrar nem encolher', async () => {
    const { container } = await abrirPainel();
    const menu = container.querySelector('aside') as HTMLElement;
    const nav = menu.querySelector('nav') as HTMLElement;
    const faixa = nav.parentElement as HTMLElement;

    expect(faixa.parentElement).toBe(menu);
    expect(faixa).toHaveClass('overflow-x-auto', 'md:overflow-visible', 'md:flex-col', 'md:flex-1');
    // O Sair anda junto com os rótulos (um só lugar, sem botão duplicado no DOM).
    const sair = within(faixa).getByRole('button', { name: /Sair/ });
    expect(screen.getAllByRole('button', { name: /Sair/ })).toHaveLength(1);
    expect(sair).toHaveClass('shrink-0', 'md:mt-auto');
    expect(sair).not.toHaveClass('mt-auto');
    // Os links ficam em linha no celular e empilhados do tablet para cima.
    expect(nav).toHaveClass('flex', 'md:block', 'md:space-y-2');
    for (const rotulo of ['Dashboard', 'Gerenciar Conteúdo', 'Anúncios', 'Aprovações', 'Usuários']) {
      const link = within(nav).getByRole('button', { name: new RegExp(`^${rotulo}`) });
      expect(link).toHaveClass('shrink-0', 'whitespace-nowrap', 'md:w-full', 'p-3', 'md:p-4');
      expect(link).not.toHaveClass('w-full');
      expect(link).not.toHaveClass('p-4');
    }
  });

  it('a linha do logo deixa livre o canto de cima, à direita, onde fica a busca flutuante do app', async () => {
    const { container } = await abrirPainel();
    const cabecalho = (container.querySelector('aside') as HTMLElement).firstElementChild as HTMLElement;
    expect(cabecalho).toHaveTextContent('Lorflux Studio');
    expect(cabecalho).toHaveClass('pr-16', 'md:px-2');
  });

  it('os títulos das telas são menores no celular e voltam aos 36 px do tablet para cima', async () => {
    await abrirPainel(ViewMode.ADMIN_ADS);
    const titulo = screen.getByRole('heading', { level: 2, name: 'Anúncios' });
    expect(titulo).toHaveClass('text-2xl', 'sm:text-4xl');
    expect(titulo).not.toHaveClass('text-4xl');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe('Fila de Aprovação no celular', () => {
  const abrirFila = async () => {
    vi.mocked(api.getAdminAprovacoes).mockResolvedValue({ itens: [edicaoDeObra, serieNova] } as any);
    const montado = render(<AprovacoesPanel />);
    await screen.findByText('Obra no ar');
    return montado;
  };
  const cartaoDe = (titulo: string) => screen.getByRole('heading', { level: 3, name: titulo }).closest('div.rounded-3xl') as HTMLElement;

  it('o cartão empilha a miniatura em cima do texto no celular e volta a ficar lado a lado a partir de sm', async () => {
    await abrirFila();
    for (const titulo of ['Obra no ar', 'Obra nova']) {
      const cartao = cartaoDe(titulo);
      expect(cartao).toHaveClass('flex-col', 'sm:flex-row', 'p-4', 'sm:p-6', 'gap-4', 'sm:gap-6');
      for (const solta of ['p-6', 'gap-6', 'flex-row']) expect(cartao).not.toHaveClass(solta);
    }
    expect(screen.getByRole('heading', { level: 2, name: /Fila de Aprovação/ })).toHaveClass('text-2xl', 'sm:text-4xl');
  });

  it('o antes e o depois da edição ficam lado a lado no celular, com o rótulo em cima, sem a coluna fixa de 96 px', async () => {
    await abrirFila();
    const linhas = Array.from(screen.getByTestId('aprovacao-mudancas-o1').children) as HTMLElement[];
    expect(linhas).toHaveLength(2);
    for (const linha of linhas) {
      // Os três filhos: rótulo, "No ar" e "Depois".
      expect(linha.children).toHaveLength(3);
      expect(linha).toHaveClass('grid-cols-2', 'sm:grid-cols-[6rem_1fr_1fr]');
      expect(linha).not.toHaveClass('grid-cols-[6rem_1fr_1fr]');
      expect(linha.children[0]).toHaveClass('col-span-2', 'sm:col-span-1');
    }
    expect(within(linhas[0]).getByText('No ar')).toBeInTheDocument();
    expect(within(linhas[0]).getByText('Depois')).toBeInTheDocument();
  });

  it('Aprovar e Devolver ficam juntos e podem quebrar de linha, em vez de sair do cartão', async () => {
    await abrirFila();
    for (const titulo of ['Obra no ar', 'Obra nova']) {
      const cartao = cartaoDe(titulo);
      const aprovar = within(cartao).getByRole('button', { name: /Aprovar/ });
      const devolver = within(cartao).getByRole('button', { name: /Devolver/ });
      expect(aprovar.parentElement).toBe(devolver.parentElement);
      expect(devolver.parentElement).toHaveClass('flex-wrap', 'md:flex-nowrap');
    }
  });

  it('a janela de devolver cabe na tela: margem de 12 px e 20 px de enchimento no celular, rolagem própria se passar da altura', async () => {
    await abrirFila();
    fireEvent.click(within(cartaoDe('Obra no ar')).getByRole('button', { name: /Devolver/ }));
    const motivo = await screen.findByPlaceholderText(/Motivo da devolução/);
    const caixa = motivo.parentElement as HTMLElement;
    const fundo = caixa.parentElement as HTMLElement;
    expect(fundo).toHaveClass('fixed', 'p-3', 'sm:p-6');
    expect(fundo).not.toHaveClass('p-6');
    expect(caixa).toHaveClass('p-5', 'sm:p-10', 'w-full', 'max-w-lg', 'max-h-[90vh]', 'overflow-y-auto');
    expect(caixa).not.toHaveClass('p-10');
    // O botão de confirmar é filho da mesma caixa que rola.
    expect(within(caixa).getByRole('button', { name: 'Confirmar devolução' })).toBeInTheDocument();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe('Anúncios no celular', () => {
  it('o título e o botão Novo Anúncio quebram de linha em vez de se espremer; do tablet para cima seguem em uma linha', async () => {
    await abrirPainel(ViewMode.ADMIN_ADS);
    const topo = screen.getByRole('heading', { level: 2, name: 'Anúncios' }).parentElement as HTMLElement;
    expect(topo).toHaveClass('flex-wrap', 'gap-3', 'md:flex-nowrap', 'md:gap-0');
    expect(within(topo).getByRole('button', { name: /Novo Anúncio/ })).toBeInTheDocument();
  });

  it('a linha do anúncio manda os botões para uma segunda linha no celular e os mantém à direita de sm em diante', async () => {
    await abrirPainel(ViewMode.ADMIN_ADS);
    const titulo = await screen.findByRole('heading', { level: 4, name: 'Promo de fim de ano' });
    const linha = titulo.parentElement!.parentElement as HTMLElement;
    expect(linha).toHaveClass('flex-wrap', 'sm:flex-nowrap', 'p-4', 'sm:p-5', 'gap-3', 'sm:gap-5');
    expect(linha).not.toHaveClass('p-5');
    const acoes = within(linha).getByTitle('Editar').parentElement as HTMLElement;
    expect(acoes).toHaveClass('shrink-0', 'w-full', 'sm:w-auto');
  });

  it('a janela Novo Anúncio cabe na tela (o campo de vídeo está nela), com as datas empilhadas abaixo de 400 px', async () => {
    await abrirPainel(ViewMode.ADMIN_ADS);
    fireEvent.click(await screen.findByRole('button', { name: /Novo Anúncio/ }));
    const caixa = (await screen.findByRole('heading', { level: 3, name: 'Novo Anúncio' })).closest('div.rounded-\\[2\\.5rem\\]') as HTMLElement;
    const fundo = caixa.parentElement as HTMLElement;
    expect(fundo).toHaveClass('fixed', 'p-3', 'sm:p-6');
    expect(fundo).not.toHaveClass('p-6');
    expect(caixa).toHaveClass('p-5', 'sm:p-10', 'max-h-[90vh]', 'overflow-y-auto');
    expect(caixa).not.toHaveClass('p-10');
    // O campo do vídeo e o botão de criar estão dentro da caixa que rola.
    expect(within(caixa).getByTestId('anuncio-video-input')).toBeInTheDocument();
    expect(within(caixa).getByRole('button', { name: 'CRIAR ANÚNCIO' })).toBeInTheDocument();
    // Início e Fim: uma coluna em 360 px, duas a partir de 400 px (as datas eram cortadas em 138 px).
    const datas = screen.getByText('Início').parentElement!.parentElement as HTMLElement;
    expect(datas).toHaveClass('grid', 'grid-cols-1', 'min-[400px]:grid-cols-2');
    expect(datas).not.toHaveClass('grid-cols-2');
  });

  it('o relatório do mês vira título em cima e números embaixo no celular, e a tabela de sempre do tablet para cima', async () => {
    const { container } = await abrirPainel(ViewMode.ADMIN_ADS);
    await waitFor(() => expect(api.getAdsReport).toHaveBeenCalled());
    const linha = (await screen.findByText(/^2 imp$/)).closest('tr') as HTMLElement;
    expect(linha).toHaveClass('flex', 'flex-wrap', 'sm:table-row');
    expect(linha.children).toHaveLength(4);
    expect(linha.children[0]).toHaveClass('w-full', 'sm:w-auto', 'sm:px-6');
    for (const celula of Array.from(linha.children)) {
      expect(celula).not.toHaveClass('px-6');
      expect(celula).toHaveClass('sm:px-6', 'sm:py-3');
    }
    // Se algo ainda passar da largura, o cartão rola; antes ele cortava a coluna (overflow-hidden).
    const tabelas = Array.from(container.querySelectorAll('table'));
    expect(tabelas.length).toBeGreaterThanOrEqual(2);
    for (const tabela of tabelas) {
      expect(tabela.parentElement).toHaveClass('overflow-x-auto');
      expect(tabela.parentElement).not.toHaveClass('overflow-hidden');
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe('Meu Estúdio no celular', () => {
  it('as abas quebram de linha e têm margem menor no celular: a aba Mensagens não sai mais da tela', async () => {
    render(<PortalEstudio onClose={vi.fn()} />);
    const numeros = await screen.findByRole('button', { name: 'Números' });
    const abas = numeros.parentElement as HTMLElement;
    expect(abas.tagName).toBe('NAV');
    expect(abas).toHaveClass('flex', 'flex-wrap', 'px-4', 'sm:px-8');
    expect(abas).not.toHaveClass('px-8');
    // Eram 3 até 16/12/2026; a quarta abre o Lorwriter (Fase 8, frente 3).
    expect(within(abas).getAllByRole('button')).toHaveLength(4);
    for (const aba of within(abas).getAllByRole('button')) {
      expect(aba).toHaveClass('px-4', 'sm:px-5');
      expect(aba).not.toHaveClass('px-5');
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe('as outras abas do painel no celular', () => {
  it('Usuários: nome e e-mail ganham a linha toda e os selos descem para uma segunda linha', async () => {
    await abrirPainel(ViewMode.ADMIN_USERS);
    const nome = await screen.findByText('Beatriz Nogueira');
    const linha = nome.parentElement!.parentElement as HTMLElement;
    expect(linha).toHaveClass('flex-wrap', 'sm:flex-nowrap', 'px-4', 'sm:px-6', 'gap-3', 'sm:gap-4');
    expect(linha).not.toHaveClass('px-6');
    const selos = linha.lastElementChild as HTMLElement;
    expect(selos).toHaveTextContent(/PREMIUM/i);
    expect(selos).toHaveClass('w-full', 'sm:w-auto');
  });

  it('Canais: a lista de canais e o detalhe se empilham no celular, lado a lado do tablet para cima', async () => {
    render(<CanaisPanel />);
    const lista = (await screen.findByText('Canal do Vin')).closest('div.rounded-3xl') as HTMLElement;
    expect(lista).toHaveClass('w-full', 'md:w-72', 'shrink-0');
    expect(lista).not.toHaveClass('w-72');
    expect(lista.parentElement).toHaveClass('flex', 'flex-col', 'md:flex-row', 'md:items-start');
    expect(screen.getByRole('heading', { level: 2, name: /Canais/ })).toHaveClass('text-2xl', 'sm:text-4xl');
  });

  it('Curadoria: o cartão do caso empilha a capa em cima do texto e a janela de remover cabe na tela', async () => {
    vi.mocked(api.getAdminCuradoria).mockResolvedValue({ casos: [casoDaCuradoria], total: 1, graves: 0 } as any);
    render(<CuradoriaPanel />);
    const cartao = await screen.findByTestId('caso-card');
    expect(cartao).toHaveClass('flex-col', 'sm:flex-row', 'p-4', 'sm:p-6', 'gap-4', 'sm:gap-6');
    for (const solta of ['p-6', 'gap-6', 'flex-row']) expect(cartao).not.toHaveClass(solta);

    fireEvent.click(within(cartao).getByRole('button', { name: /Remover/ }));
    const janela = await screen.findByRole('dialog');
    expect(janela.parentElement).toHaveClass('fixed', 'p-3', 'sm:p-6');
    expect(janela).toHaveClass('p-5', 'sm:p-10', 'max-h-[90vh]', 'overflow-y-auto');
    expect(janela).not.toHaveClass('p-10');
    expect(within(janela).getByRole('button', { name: 'Confirmar remoção' })).toBeInTheDocument();
  });

  it('Royalties: as quatro tabelas rolam para o lado dentro do cartão, em vez de serem cortadas pela borda', async () => {
    const { container } = render(<RoyaltiesPanel />);
    await screen.findByText('Sem apoios no período');
    const tabelas = Array.from(container.querySelectorAll('table'));
    expect(tabelas).toHaveLength(4);
    for (const tabela of tabelas) {
      expect(tabela.parentElement).toHaveClass('overflow-x-auto');
      expect(tabela.parentElement).not.toHaveClass('overflow-hidden');
    }
    expect(screen.getByRole('heading', { level: 2, name: /Royalties/ })).toHaveClass('text-2xl', 'sm:text-4xl');
  });
});
