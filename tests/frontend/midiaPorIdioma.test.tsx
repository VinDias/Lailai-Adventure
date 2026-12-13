/**
 * Fase 7, frente B, itens 1 e 2: janela de legendas e capas por idioma
 * (components/MidiaPorIdioma.tsx) e a regra de capa com volta para a original
 * (utils/capaPorIdioma.ts).
 *
 * O QUE ESTE ARQUIVO GARANTE
 * - capa do idioma vale; vazia, só espaços ou ausente cai na original;
 * - a janela mostra os 4 idiomas, o que já foi enviado e o que usa a original;
 * - enviar manda o arquivo certo ao idioma certo (legenda, capa da obra, capa
 *   do episódio) e atualiza a linha; remover idem;
 * - a mensagem do servidor (ex.: "episódio no ar") aparece e nada muda;
 * - obra e episódio de quadrinho não mostram a parte de legenda.
 * O QUE NÃO GARANTE: o servidor (tests/backend/midiaPorIdioma.test.js).
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { capaDaObra, capaDoEpisodio } from '../../utils/capaPorIdioma';

vi.mock('../../config/api', () => ({ default: 'http://localhost:3000' }));
vi.mock('../../services/api', () => ({
  api: { enviarMidiaIdioma: vi.fn(), removerMidiaIdioma: vi.fn() },
}));
import { api } from '../../services/api';
import MidiaPorIdioma from '../../components/MidiaPorIdioma';

describe('capaPorIdioma', () => {
  it('a capa do idioma vale; sem ela vale a original', () => {
    const obra = { cover_image: 'original.jpg', coverByLang: { en: 'en.jpg', es: '', zh: '   ' } };
    expect(capaDaObra(obra, 'en')).toBe('en.jpg');
    expect(capaDaObra(obra, 'es')).toBe('original.jpg');
    expect(capaDaObra(obra, 'zh')).toBe('original.jpg');
    expect(capaDaObra(obra, 'pt')).toBe('original.jpg');
  });
  it('obra antiga, sem o campo, continua com a original; obra nula não quebra', () => {
    expect(capaDaObra({ cover_image: 'o.jpg' }, 'en')).toBe('o.jpg');
    expect(capaDaObra({ cover_image: 'o.jpg', coverByLang: null }, 'en')).toBe('o.jpg');
    expect(capaDaObra(undefined, 'en')).toBeUndefined();
  });
  it('episódio: mesma regra, com a thumbnail como original', () => {
    expect(capaDoEpisodio({ thumbnail: 't.jpg', thumbnailByLang: { zh: 'zh.png' } }, 'zh')).toBe('zh.png');
    expect(capaDoEpisodio({ thumbnail: 't.jpg', thumbnailByLang: { zh: 'zh.png' } }, 'en')).toBe('t.jpg');
    expect(capaDoEpisodio({ thumbnail: 't.jpg' }, 'en')).toBe('t.jpg');
  });
});

const arquivo = (nome: string, tipo: string) => new File(['conteudo'], nome, { type: tipo });
async function enviar(botao: string, f: File) {
  fireEvent.click(screen.getByRole('button', { name: botao }));
  fireEvent.change(screen.getByTestId('midia-arquivo'), { target: { files: [f] } });
}

beforeEach(() => {
  vi.mocked(api.enviarMidiaIdioma).mockReset();
  vi.mocked(api.removerMidiaIdioma).mockReset();
  // jsdom não abre o seletor de arquivo
  HTMLInputElement.prototype.click = vi.fn();
});

describe('janela de legendas e capas por idioma', () => {
  it('mostra os quatro idiomas, o que já foi enviado e o que usa a original', () => {
    render(<MidiaPorIdioma alvo="episodio" id="ep1" titulo="EP1" subtitles={[{ language: 'en', url: 'u' }]} capas={{ es: 'https://cdn/es.jpg' }} onClose={() => {}} />);
    for (const c of ['pt', 'en', 'es', 'zh']) expect(screen.getByTestId(`midia-${c}`)).toBeInTheDocument();
    expect(within(screen.getByTestId('midia-en')).getByText('Enviada')).toBeInTheDocument();
    expect(within(screen.getByTestId('midia-pt')).getByText('Sem legenda')).toBeInTheDocument();
    expect(within(screen.getByTestId('midia-es')).getByText('Enviada')).toBeInTheDocument();
    expect(within(screen.getByTestId('midia-zh')).getByText('Usa a original')).toBeInTheDocument();
  });

  it('enviar legenda: arquivo certo, idioma certo, linha atualizada e onChange avisado', async () => {
    const onChange = vi.fn();
    vi.mocked(api.enviarMidiaIdioma).mockResolvedValue({ subtitles: [{ language: 'zh', url: 'u' }] });
    render(<MidiaPorIdioma alvo="episodio" id="ep1" titulo="EP1" onClose={() => {}} onChange={onChange} />);
    const srt = arquivo('legenda.srt', 'application/x-subrip');
    await enviar('Enviar legenda 中文', srt);
    await waitFor(() => expect(api.enviarMidiaIdioma).toHaveBeenCalledWith('legenda', 'ep1', 'zh', srt));
    await waitFor(() => expect(within(screen.getByTestId('midia-zh')).getByText('Enviada')).toBeInTheDocument());
    expect(screen.getByRole('status')).toHaveTextContent('Legenda salva.');
    expect(onChange).toHaveBeenCalledWith({ subtitles: [{ language: 'zh', url: 'u' }] });
  });

  it('capa do episódio e capa da obra vão para o tipo certo', async () => {
    vi.mocked(api.enviarMidiaIdioma).mockResolvedValue({ thumbnailByLang: { en: 'https://cdn/en.jpg' } });
    const { unmount } = render(<MidiaPorIdioma alvo="episodio" id="ep1" titulo="EP1" onClose={() => {}} />);
    const jpg = arquivo('c.jpg', 'image/jpeg');
    await enviar('Enviar capa English', jpg);
    await waitFor(() => expect(api.enviarMidiaIdioma).toHaveBeenCalledWith('capaEpisodio', 'ep1', 'en', jpg));
    unmount();

    vi.mocked(api.enviarMidiaIdioma).mockClear();
    vi.mocked(api.enviarMidiaIdioma).mockResolvedValue({ coverByLang: { es: 'https://cdn/es.png' } });
    render(<MidiaPorIdioma alvo="obra" id="s1" titulo="Obra" onClose={() => {}} />);
    const png = arquivo('c.png', 'image/png');
    await enviar('Enviar capa Español', png);
    await waitFor(() => expect(api.enviarMidiaIdioma).toHaveBeenCalledWith('capaObra', 's1', 'es', png));
  });

  it('remover legenda e capa chama o servidor e volta ao estado "sem"', async () => {
    vi.mocked(api.removerMidiaIdioma).mockResolvedValueOnce({ subtitles: [] }).mockResolvedValueOnce({ thumbnailByLang: { en: '' } });
    render(<MidiaPorIdioma alvo="episodio" id="ep1" titulo="EP1" subtitles={[{ language: 'en', url: 'u' }]} capas={{ en: 'https://cdn/en.jpg' }} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remover legenda English' }));
    await waitFor(() => expect(api.removerMidiaIdioma).toHaveBeenCalledWith('legenda', 'ep1', 'en'));
    await waitFor(() => expect(within(screen.getByTestId('midia-en')).getByText('Sem legenda')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Remover capa English' }));
    await waitFor(() => expect(api.removerMidiaIdioma).toHaveBeenCalledWith('capaEpisodio', 'ep1', 'en'));
    await waitFor(() => expect(within(screen.getByTestId('midia-en')).getByText('Usa a original')).toBeInTheDocument());
    expect(screen.getByRole('status')).toHaveTextContent('Volta a valer a original');
  });

  it('recusa do servidor (episódio no ar, arquivo ruim): a mensagem dele aparece e a linha não muda', async () => {
    vi.mocked(api.enviarMidiaIdioma).mockRejectedValue(new Error('Episódio no ar ou em análise: peça ao moderador para trocar a legenda ou a capa.'));
    render(<MidiaPorIdioma alvo="episodio" id="ep1" titulo="EP1" onClose={() => {}} />);
    await enviar('Enviar legenda Español', arquivo('x.srt', 'text/plain'));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('peça ao moderador'));
    expect(within(screen.getByTestId('midia-es')).getByText('Sem legenda')).toBeInTheDocument();
  });

  it('obra e capítulo de quadrinho: só capa, sem a parte de legenda', () => {
    render(<MidiaPorIdioma alvo="obra" id="s1" titulo="Obra" semLegenda onClose={() => {}} />);
    expect(screen.queryByRole('button', { name: /legenda/i })).toBeNull();
    expect(screen.getByRole('button', { name: 'Enviar capa English' })).toBeInTheDocument();
  });
});

/**
 * Regressão (13/12/2026, conferência das telas da fase 8 em 360 e 390 px): com
 * uma mudança pendente na edição de item no ar, a linha do idioma tem o texto
 * "Nova, aguardando aprovação", Trocar e Desfazer. A linha não quebrava e o
 * Desfazer saía do quadro do idioma (em 360 px, cortado pela borda da janela).
 * jsdom não mede tela: o pino confere que a linha pode quebrar e que os botões
 * descem juntos, à direita. A medida em pixels é feita no Chromium do
 * Playwright (capturas da fase 8).
 */
describe('linha do idioma no celular', () => {
  it('com mudança pendente, a linha quebra e Trocar e Desfazer ficam juntos à direita', () => {
    const edicao = {
      id: 'ep1', alvo: 'episodio', seriesId: 's1', status: 'editando', motivo: null, total: 2,
      mudancas: { capas: { en: 'https://cdn/en-nova.jpg' }, legendas: { en: { url: 'https://cdn/en-nova.vtt' } } },
    };
    render(<MidiaPorIdioma alvo="episodio" id="ep1" titulo="EP1" emEdicao edicao={edicao as any} capas={{ en: 'https://cdn/en.jpg' }} onClose={() => {}} />);
    const quadro = screen.getByTestId('midia-en');
    for (const [rotulo, tipo] of [['Legenda', 'legenda'], ['Capa', 'capa']]) {
      const linha = within(quadro).getByText(rotulo).parentElement!;
      expect(linha).toHaveClass('flex-wrap');
      const trocar = within(quadro).getByRole('button', { name: `Trocar ${tipo} English` });
      const desfazer = within(quadro).getByRole('button', { name: `Desfazer ${tipo} English` });
      expect(desfazer.parentElement).toBe(trocar.parentElement);
      expect(desfazer.parentElement).toHaveClass('ml-auto');
      expect(desfazer.parentElement!.parentElement).toBe(linha);
    }
  });
});
