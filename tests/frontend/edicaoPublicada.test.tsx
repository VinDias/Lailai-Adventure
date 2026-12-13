/**
 * Fase 8, item 1: edição pelo autor de obra NO AR e de capítulo NO AR de obra
 * de vídeo, nas telas (Meu Estúdio e Fila de Aprovação).
 *
 * O QUE ESTES TESTES GARANTEM:
 * - obra no ar ganha "Editar obra" e "Capas por idioma"; o modal avisa que a
 *   mudança vai para a fila e a versão atual fica no ar; salvar manda só para
 *   a edição; a obra passa a mostrar a edição com enviar e descartar; enviada,
 *   fica "em análise" sem botões; devolvida mostra o motivo;
 * - capítulo de vídeo no ar ganha "Editar capítulo" e "Legendas e capas por
 *   idioma"; a janela de idiomas avisa, mostra o que está pendente e o botão
 *   "Desfazer" no idioma com mudança;
 * - capítulo de quadrinhos no ar continua com a edição dos painéis, sem estes
 *   botões;
 * - Fila: o item `edicao` mostra o que é e o antes e o depois de cada campo;
 *   Aprovar e Devolver chamam as rotas da edição; não tem "Ler episódio".
 *
 * O QUE NÃO GARANTEM: que o ar não muda, a guarda de dono e a troca na
 * aprovação: isso é tests/backend/edicaoPublicada.test.js.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';

vi.mock('../../services/api', () => ({
  api: {
    getMeuEstudio: vi.fn(),
    getPortalResumo: vi.fn(),
    getPortalSeries: vi.fn(),
    getPortalMensagens: vi.fn(),
    getEpisodesBySeries: vi.fn(),
    getPortalRevisoes: vi.fn(),
    getPortalEdicoes: vi.fn(),
    salvarEdicaoTexto: vi.fn(),
    enviarCapaDaEdicao: vi.fn(),
    desfazerCapaDaEdicao: vi.fn(),
    enviarEdicao: vi.fn(),
    descartarEdicao: vi.fn(),
    enviarMidiaIdioma: vi.fn(),
    removerMidiaIdioma: vi.fn(),
    getAdminAprovacoes: vi.fn(),
    aprovarEdicaoAdmin: vi.fn(),
    aprovarRevisaoAdmin: vi.fn(),
    aprovarEpisodioAdmin: vi.fn(),
    aprovarSerieAdmin: vi.fn(),
    devolverAprovacao: vi.fn(),
  },
}));

import { api } from '../../services/api';
import PortalEstudio from '../../components/PortalEstudio';
import AprovacoesPanel from '../../components/Admin/AprovacoesPanel';

const obraNoAr = { _id: 's1', title: 'Obra No Ar', description: 'Sinopse do ar', cover_image: 'https://cdn/capa.jpg', isPublished: true, submittedAt: null, content_type: 'vcine', channelId: 'c1' };
const quadrinhoNoAr = { _id: 's2', title: 'Quadrinho No Ar', description: '', cover_image: '', isPublished: true, submittedAt: null, content_type: 'hiqua', channelId: 'c1' };
const capNoAr = { _id: 'ep1', title: 'Cap de vídeo', description: 'Sinopse do cap', episode_number: 1, status: 'published', submittedAt: null, thumbnail: 'https://cdn/t.jpg', subtitles: [{ language: 'pt', url: 'https://cdn/pt.vtt' }], thumbnailByLang: {} };

const edicao = (extra: Record<string, any> = {}) => ({
  alvo: 'obra', id: 's1', seriesId: 's1', status: 'editando', submittedAt: null, devolucao: null,
  mudancas: { title: 'Título novo', capas: {}, legendas: {} }, total: 1, ...extra,
});

const cliqueOriginal = HTMLInputElement.prototype.click;
beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  HTMLInputElement.prototype.click = vi.fn(); // jsdom não abre o seletor de arquivo
  vi.mocked(api.getMeuEstudio).mockResolvedValue({ canais: [{ channelId: 'c1', name: 'Canal Um', avatar: null, obras: 2, pendentes: 0, mensagensNaoLidas: 0 }] } as any);
  vi.mocked(api.getPortalResumo).mockResolvedValue({ period: '2026-12', status: 'aberto', canais: [], superReader: { porCanal: [] }, periodosFechadosDisponiveis: [] } as any);
  vi.mocked(api.getPortalSeries).mockResolvedValue({ series: [obraNoAr, quadrinhoNoAr] } as any);
  vi.mocked(api.getPortalMensagens).mockResolvedValue({ canalId: 'c1', mensagens: [] } as any);
  vi.mocked(api.getPortalRevisoes).mockResolvedValue({ revisoes: [] });
  vi.mocked(api.getPortalEdicoes).mockResolvedValue({ edicoes: [] });
  vi.mocked(api.getEpisodesBySeries).mockImplementation(async (id: string) => (id === 's1' ? [capNoAr] : [{ ...capNoAr, _id: 'ep9', title: 'Cap quadrinho', panels: [] }]) as any);
});
afterEach(() => {
  HTMLInputElement.prototype.click = cliqueOriginal;
});

async function abrirObras() {
  render(<PortalEstudio onClose={vi.fn()} />);
  fireEvent.click(await screen.findByText('Obras'));
  return screen.findByTestId('portal-obra-card-s1');
}

describe('Meu Estúdio — obra no ar', () => {
  it('oferece editar e capas por idioma; o modal avisa da fila; salvar vai para a edição e aparece enviar e descartar', async () => {
    const card = await abrirObras();
    await waitFor(() => expect(api.getPortalEdicoes).toHaveBeenCalledWith('s1'));
    expect(api.getPortalEdicoes).toHaveBeenCalledWith('s2');
    expect(within(card).getByRole('button', { name: 'Capas por idioma' })).toBeInTheDocument();
    expect(screen.queryByTestId('portal-edicao-s1')).not.toBeInTheDocument();

    vi.mocked(api.salvarEdicaoTexto).mockResolvedValue({ edicao: edicao() } as any);
    fireEvent.click(within(card).getByRole('button', { name: 'Editar obra' }));
    expect(await screen.findByTestId('portal-edicao-obra-aviso')).toHaveTextContent('A versão atual continua no ar até a aprovação');
    expect(screen.getByLabelText('Título')).toHaveValue('Obra No Ar');
    fireEvent.change(screen.getByLabelText('Título'), { target: { value: 'Título novo' } });
    fireEvent.click(screen.getByTestId('portal-edicao-obra-salvar'));
    // Só o campo que mudou (a sinopse reenviada seria traduzida de novo).
    await waitFor(() => expect(api.salvarEdicaoTexto).toHaveBeenCalledWith('obras', 's1', { title: 'Título novo' }));
    expect(api.enviarCapaDaEdicao).not.toHaveBeenCalled();

    const linha = await screen.findByTestId('portal-edicao-s1');
    expect(linha).toHaveTextContent('Edição não enviada · 1 mudança');
    // A obra continua mostrando o título do ar.
    expect(within(card).getByText('Obra No Ar')).toBeInTheDocument();

    vi.mocked(api.enviarEdicao).mockResolvedValue({ edicao: edicao({ status: 'enviada', submittedAt: '2026-12-12T22:00:00.000Z' }) } as any);
    fireEvent.click(within(linha).getByRole('button', { name: 'Enviar edição para aprovação' }));
    await waitFor(() => expect(api.enviarEdicao).toHaveBeenCalledWith('obras', 's1'));
    await waitFor(() => expect(screen.getByTestId('portal-edicao-s1')).toHaveTextContent('Edição em análise'));
    expect(within(screen.getByTestId('portal-edicao-s1')).queryByRole('button')).not.toBeInTheDocument();
    expect(await screen.findByTestId('portal-envio-aviso')).toHaveTextContent('Edição enviada para aprovação.');
  });

  it('edição devolvida: mostra o motivo; descartar apaga a linha', async () => {
    vi.mocked(api.getPortalEdicoes).mockImplementation(async (id: string) => ({
      edicoes: id === 's1' ? [edicao({ devolucao: { motivo: 'A capa nova está sem o título.', em: '2026-12-12T20:00:00.000Z' } })] : [],
    }) as any);
    vi.mocked(api.descartarEdicao).mockResolvedValue({ descartada: true, apagadosDoBunny: 1 });
    await abrirObras();
    const linha = await screen.findByTestId('portal-edicao-s1');
    expect(linha).toHaveTextContent('Edição devolvida');
    expect(within(linha).getByText('Motivo: A capa nova está sem o título.')).toBeInTheDocument();
    fireEvent.click(within(linha).getByRole('button', { name: 'Descartar edição' }));
    await waitFor(() => expect(api.descartarEdicao).toHaveBeenCalledWith('obras', 's1'));
    await waitFor(() => expect(screen.queryByTestId('portal-edicao-s1')).not.toBeInTheDocument());
  });

  // Revisão de 12/12: a janela copia o pendente ao abrir. Aberta antes de as
  // edições chegarem, mostrava o que está no ar como se nada estivesse pendente.
  it('clicar antes de as edições chegarem: a janela espera e abre com o que está pendente', async () => {
    let soltar: (v: any) => void = () => {};
    vi.mocked(api.getPortalEdicoes).mockImplementation(((id: string) => (id === 's1'
      ? new Promise(res => { soltar = res; })
      : Promise.resolve({ edicoes: [] }))) as any);
    const card = await abrirObras();
    await waitFor(() => expect(api.getPortalEdicoes).toHaveBeenCalledWith('s1'));
    fireEvent.click(within(card).getByRole('button', { name: 'Editar obra' }));
    await new Promise(r => setTimeout(r, 20));
    expect(screen.queryByTestId('portal-edicao-obra')).not.toBeInTheDocument();
    soltar({ edicoes: [edicao()] });
    expect(await screen.findByTestId('portal-edicao-obra')).toBeInTheDocument();
    expect(screen.getByLabelText('Título')).toHaveValue('Título novo');
  });

  it('o texto salvou e a capa falhou: a obra já mostra a mudança e salvar de novo manda só a capa', async () => {
    const card = await abrirObras();
    await waitFor(() => expect(api.getPortalEdicoes).toHaveBeenCalledWith('s1'));
    vi.mocked(api.salvarEdicaoTexto).mockResolvedValue({ edicao: edicao({ mudancas: { description: 'Sinopse nova', capas: {}, legendas: {} } }) } as any);
    vi.mocked(api.enviarCapaDaEdicao).mockRejectedValueOnce(new Error('Capa grande demais (máximo de 5 MB).'));
    fireEvent.click(within(card).getByRole('button', { name: 'Editar obra' }));
    const modal = await screen.findByTestId('portal-edicao-obra');
    fireEvent.change(within(modal).getByLabelText('Descrição'), { target: { value: 'Sinopse nova' } });
    fireEvent.change(within(modal).getByTestId('portal-edicao-obra-capa'), { target: { files: [new File(['x'], 'c.jpg', { type: 'image/jpeg' })] } });
    fireEvent.click(within(modal).getByTestId('portal-edicao-obra-salvar'));
    expect(await within(modal).findByRole('alert')).toHaveTextContent('Capa grande demais');
    expect(await screen.findByTestId('portal-edicao-s1')).toHaveTextContent('1 mudança');

    vi.mocked(api.enviarCapaDaEdicao).mockResolvedValue({ edicao: edicao({ mudancas: { description: 'Sinopse nova', capa: 'https://cdn/nova.jpg', capas: {}, legendas: {} }, total: 2 }) } as any);
    fireEvent.click(within(modal).getByTestId('portal-edicao-obra-salvar'));
    await waitFor(() => expect(api.enviarCapaDaEdicao).toHaveBeenCalledTimes(2));
    // A sinopse não vai de novo (seria traduzida de novo).
    expect(api.salvarEdicaoTexto).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByTestId('portal-edicao-s1')).toHaveTextContent('2 mudanças'));
  });

  it('edição em análise: o modal abre só para ver (campos travados) e avisa', async () => {
    vi.mocked(api.getPortalEdicoes).mockImplementation(async (id: string) => ({ edicoes: id === 's1' ? [edicao({ status: 'enviada' })] : [] }) as any);
    const card = await abrirObras();
    await screen.findByTestId('portal-edicao-s1');
    fireEvent.click(within(card).getByRole('button', { name: 'Editar obra' }));
    expect(await screen.findByTestId('portal-edicao-obra-aviso')).toHaveTextContent('Edição em análise');
    expect(screen.getByLabelText('Título')).toBeDisabled();
    expect(screen.getByLabelText('Título')).toHaveValue('Título novo');
    expect(screen.getByTestId('portal-edicao-obra-salvar')).toBeDisabled();
  });
});

describe('Meu Estúdio — capítulo no ar', () => {
  it('de vídeo: editar capítulo e legendas e capas por idioma, com o que está pendente e o Desfazer', async () => {
    vi.mocked(api.getPortalEdicoes).mockImplementation(async (id: string) => ({
      edicoes: id === 's1' ? [edicao({ alvo: 'episodio', id: 'ep1', mudancas: { capas: {}, legendas: { en: { url: 'https://cdn/en-nova.vtt', bytes: 30 } } }, total: 1 })] : [],
    }) as any);
    const card = await abrirObras();
    fireEvent.click(within(card).getByText('Obra No Ar'));
    const bloco = await screen.findByTestId('portal-edicao-ep-ep1');
    expect(within(bloco).getByRole('button', { name: 'Editar capítulo' })).toBeInTheDocument();
    expect(await within(bloco).findByTestId('portal-edicao-linha-ep1')).toHaveTextContent('Edição não enviada · 1 mudança');

    fireEvent.click(within(bloco).getByRole('button', { name: 'Legendas e capas por idioma' }));
    expect(await screen.findByTestId('midia-aviso-edicao')).toHaveTextContent('só vai ao ar depois da aprovação');
    expect(screen.getByTestId('midia-pendente-legenda-en')).toHaveTextContent('Nova, aguardando aprovação');
    // PT tem legenda no ar e nada pendente: botão de remover (marca a remoção).
    expect(within(screen.getByTestId('midia-pt')).getByRole('button', { name: 'Remover legenda Português (PT-BR)' })).toBeInTheDocument();

    vi.mocked(api.enviarMidiaIdioma).mockResolvedValue({
      edicao: edicao({ alvo: 'episodio', id: 'ep1', mudancas: { capas: { es: 'https://cdn/es-nova.jpg' }, legendas: { en: { url: 'https://cdn/en-nova.vtt' } } }, total: 2 }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar capa Español' }));
    fireEvent.change(screen.getByTestId('midia-arquivo'), { target: { files: [new File(['x'], 'c.jpg', { type: 'image/jpeg' })] } });
    await waitFor(() => expect(api.enviarMidiaIdioma).toHaveBeenCalledWith('capaEpisodio', 'ep1', 'es', expect.any(File)));
    expect(await screen.findByTestId('midia-pendente-capa-es')).toHaveTextContent('Nova, aguardando aprovação');
    expect(screen.getByRole('status')).toHaveTextContent('Guardado na edição');
    await waitFor(() => expect(screen.getByTestId('portal-edicao-linha-ep1')).toHaveTextContent('2 mudanças'));

    vi.mocked(api.removerMidiaIdioma).mockResolvedValue({
      desfeito: true,
      edicao: edicao({ alvo: 'episodio', id: 'ep1', mudancas: { capas: { es: 'https://cdn/es-nova.jpg' }, legendas: {} }, total: 1 }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Desfazer legenda English' }));
    await waitFor(() => expect(api.removerMidiaIdioma).toHaveBeenCalledWith('legenda', 'ep1', 'en'));
    await waitFor(() => expect(screen.queryByTestId('midia-pendente-legenda-en')).not.toBeInTheDocument());
    expect(screen.getByRole('status')).toHaveTextContent('Mudança desfeita.');
  });

  it('obra fora do ar com capítulo de vídeo no ar: as edições vêm ao abrir a obra', async () => {
    vi.mocked(api.getPortalSeries).mockResolvedValue({ series: [{ ...obraNoAr, isPublished: false }, quadrinhoNoAr] } as any);
    vi.mocked(api.getPortalEdicoes).mockImplementation(async (id: string) => ({
      edicoes: id === 's1' ? [edicao({ alvo: 'episodio', id: 'ep1', mudancas: { capas: {}, legendas: { en: { url: 'https://cdn/en-nova.vtt', bytes: 30 } } }, total: 1 })] : [],
    }) as any);
    const card = await abrirObras();
    expect(api.getPortalEdicoes).not.toHaveBeenCalledWith('s1');
    fireEvent.click(within(card).getByText('Obra No Ar'));
    const bloco = await screen.findByTestId('portal-edicao-ep-ep1');
    expect(await within(bloco).findByTestId('portal-edicao-linha-ep1')).toHaveTextContent('1 mudança');
    fireEvent.click(within(bloco).getByRole('button', { name: 'Legendas e capas por idioma' }));
    expect(await screen.findByTestId('midia-pendente-legenda-en')).toHaveTextContent('Nova, aguardando aprovação');
  });

  it('de quadrinhos: continua com a edição dos painéis, sem editar capítulo nem idiomas', async () => {
    render(<PortalEstudio onClose={vi.fn()} />);
    fireEvent.click(await screen.findByText('Obras'));
    fireEvent.click(await screen.findByText('Quadrinho No Ar'));
    await screen.findByText('Cap quadrinho');
    expect(screen.getByTestId('portal-revisao-ep9')).toBeInTheDocument();
    expect(screen.queryByTestId('portal-edicao-ep-ep9')).not.toBeInTheDocument();
    expect(screen.queryByTestId('portal-midia-ep-ep9')).not.toBeInTheDocument();
  });
});

describe('Fila de Aprovação — edição de obra no ar', () => {
  const item = {
    tipo: 'edicao', id: 's1', alvo: 'obra', title: 'Obra No Ar', thumbnail: 'https://cdn/capa.jpg', content_type: 'vcine',
    serie: { id: 's1', title: 'Obra No Ar', isPublished: true }, canal: { id: 'c1', name: 'Canal Um' }, submittedAt: '2026-12-12T22:00:00.000Z',
    mudancas: [
      { campo: 'title', antes: 'Obra No Ar', depois: 'Título novo' },
      { campo: 'capaIdioma', idioma: 'en', antes: null, depois: 'https://cdn/en.jpg' },
    ],
  };
  beforeEach(() => {
    vi.mocked(api.getAdminAprovacoes).mockResolvedValue({ itens: [item], naoClassificadas: 0 } as any);
  });

  it('mostra o que é e o antes e o depois; sem "Ler episódio"', async () => {
    render(<AprovacoesPanel />);
    expect(await screen.findByText('Edição de obra no ar')).toBeInTheDocument();
    const dif = screen.getByTestId('aprovacao-mudancas-s1');
    expect(within(dif).getByText('Título')).toBeInTheDocument();
    expect(within(dif).getByText('Título novo')).toBeInTheDocument();
    expect(within(dif).getByText('Capa (EN)')).toBeInTheDocument();
    expect(within(dif).getByText('usa a original')).toBeInTheDocument();
    expect(screen.getByText(/Aprovar troca só o que aparece abaixo/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Ler episódio|Ler edição/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/^Série:/)).not.toBeInTheDocument();
  });

  it('Aprovar chama a rota da edição; Devolver usa a rota genérica com tipo "edicao"', async () => {
    vi.mocked(api.aprovarEdicaoAdmin).mockResolvedValue({} as any);
    vi.mocked(api.devolverAprovacao).mockResolvedValue({ success: true, mensagem: {} } as any);
    render(<AprovacoesPanel />);
    fireEvent.click(await screen.findByRole('button', { name: /Aprovar/ }));
    await waitFor(() => expect(api.aprovarEdicaoAdmin).toHaveBeenCalledWith('s1'));
    expect(api.aprovarSerieAdmin).not.toHaveBeenCalled();

    fireEvent.click(await screen.findByRole('button', { name: /Devolver/ }));
    fireEvent.change(screen.getByPlaceholderText(/Motivo da devolução/), { target: { value: 'Capa em inglês com erro' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar devolução' }));
    await waitFor(() => expect(api.devolverAprovacao).toHaveBeenCalledWith('edicao', 's1', 'Capa em inglês com erro'));
  });
});
