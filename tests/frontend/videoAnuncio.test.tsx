/**
 * Fase 8, item 2 (proposta 804486): vídeo do anúncio enviado no cadastro do
 * Painel Admin, tocando no anúncio de tela cheia (pulável). Combinado com o
 * cliente em 11 e 12/12/2026: até 10 s, sempre 9:16, H.264 em até 720x1280,
 * acima de 50 MB recusado antes da conversão, o banner do feed nunca toca
 * vídeo, a imagem fica opcional com vídeo.
 *
 * O QUE ESTES TESTES GARANTEM:
 * - as regras de shared/regrasVideoAnuncio.mjs (as mesmas do servidor):
 *   duração, proporção (com a rotação do celular), tamanho, formato, o que
 *   tocar e o teto de 720x1280 no HLS;
 * - o envio no cadastro (components/Admin/VideoDoAnuncio): recusa ANTES de
 *   enviar o que passa de 50 MB, o formato errado, o que passa de 10 s e o que
 *   não é 9:16; manda ao servidor tamanho, tipo, nome e medidas; envia pelo
 *   TUS (falso) com a autorização recebida; o formulário espera o envio e
 *   recebe o vídeo depois; acompanha a conversão até pronto, recusado ou erro;
 *   arquivo que o navegador não lê segue (o servidor confere depois); o vídeo
 *   enviado e trocado, tirado ou cancelado é descartado no servidor, e o vídeo
 *   que o anúncio já tinha salvo não;
 * - o anúncio de tela cheia (AdComponent): sem vídeo, EXATAMENTE como antes
 *   (a imagem); com MP4, o <video> com a imagem de capa; com HLS, o hls.js
 *   com o teto de 720x1280 posto ANTES de carregar e o token repetido nos
 *   pedaços; sem imagem, a capa do Bunny; vídeo que falha não prende ninguém;
 * - o banner do feed (Ads) pede só anúncio com imagem e nunca põe vídeo;
 * - api.getRandomAd escolhe por lugar;
 * - o cadastro (AdminDashboard): com vídeo, a imagem é opcional e o pedido
 *   leva o video_id; o salvar espera o envio; o erro do servidor aparece com o
 *   motivo (garantia A5); fechar sem salvar descarta o vídeo enviado.
 *
 * O QUE NÃO GARANTEM: o envio TUS em si (tests/frontend/envioVideoTus.test.ts),
 * as guardas do servidor (tests/backend/videoAnuncio.test.js) e o vídeo
 * tocando de verdade num aparelho (jsdom não toca vídeo).
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom';

const { MockHls, hlsInstancias } = vi.hoisted(() => {
  const instancias: any[] = [];
  const Ctor = vi.fn(function HlsMock(this: any, cfg: any) {
    const handlers: Record<string, Function[]> = {};
    const inst = {
      cfg,
      handlers,
      levels: [] as any[],
      autoLevelCapping: -1,
      startLevel: -1,
      loadSource: vi.fn(),
      attachMedia: vi.fn(),
      startLoad: vi.fn(),
      destroy: vi.fn(),
      on: vi.fn((ev: string, fn: Function) => { (handlers[ev] ||= []).push(fn); }),
      emitir: (ev: string, data: any) => (handlers[ev] || []).forEach(fn => fn(ev, data)),
    };
    // A ordem importa: o teto tem de estar posto quando startLoad é chamado.
    inst.startLoad.mockImplementation(() => { (inst as any).tetoNoStartLoad = inst.autoLevelCapping; (inst as any).inicioNoStartLoad = inst.startLevel; });
    instancias.push(inst);
    return inst;
  }) as any;
  Ctor.isSupported = vi.fn(() => true);
  Ctor.Events = { MANIFEST_PARSED: 'hlsManifestParsed', ERROR: 'hlsError' };
  return { MockHls: Ctor, hlsInstancias: instancias };
});
vi.mock('hls.js', () => ({ default: MockHls }));

vi.mock('../../services/api', () => ({
  api: {
    getRandomAd: vi.fn(),
    getPublicSettings: vi.fn(),
    trackAdImpression: vi.fn(),
    trackAdClick: vi.fn(),
    autorizarEnvioVideoAnuncio: vi.fn(),
    getEstadoVideoAnuncio: vi.fn(),
    descartarVideoAnuncio: vi.fn(),
    // AdminDashboard
    getAdminContent: vi.fn(),
    getAdminStats: vi.fn(),
    listChannels: vi.fn(),
    getAdminAprovacoes: vi.fn(),
    getAdminCuradoria: vi.fn(),
    getAds: vi.fn(),
    createAd: vi.fn(),
    updateAd: vi.fn(),
    getAdsReport: vi.fn(),
  },
}));
vi.mock('../../utils/consent', async (orig) => ({ ...(await orig<any>()), hasAdConsent: vi.fn(() => false), loadAdSense: vi.fn() }));
// Dentro do AdminDashboard o VideoDoAnuncio usa o envio e a leitura de verdade: aqui são falsos.
vi.mock('../../utils/envioVideoTus', async (orig) => ({ ...(await orig<any>()), enviarVideoTus: vi.fn() }));
vi.mock('../../utils/medidasDoVideo', () => ({ lerMedidasDoVideo: vi.fn() }));

import { api } from '../../services/api';
import * as regras from '../../shared/regrasVideoAnuncio.mjs';
import VideoDoAnuncio from '../../components/Admin/VideoDoAnuncio';
import AdComponent from '../../components/AdComponent';
import Ads from '../../components/Ads';
import { ErroEnvioVideo, enviarVideoTus } from '../../utils/envioVideoTus';
import { lerMedidasDoVideo } from '../../utils/medidasDoVideo';
import AdminDashboard from '../../components/Admin/AdminDashboard';
import { ViewMode } from '../../types';
import { cabeNoLugar } from '../../utils/escolherAnuncio';

const MB = 1024 * 1024;
const AUTORIZACAO = { videoId: 'vid-anuncio-1', libraryId: '4242', endpoint: 'https://video.bunny.falso/tusupload', assinatura: 'abc', expira: 1900000000, validadeSegundos: 1800, tamanhoMaximo: 50 * MB };
const arquivo = (nome = 'promo.mp4', tipo = 'video/mp4', tamanho = 8 * MB) => {
  const f = new File(['x'], nome, { type: tipo });
  Object.defineProperty(f, 'size', { value: tamanho });
  return f;
};
const VERTICAL = { duracao: 9.6, largura: 1080, altura: 1920 };

beforeEach(() => {
  vi.clearAllMocks();
  hlsInstancias.length = 0;
  // jsdom não toca vídeo.
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
  vi.mocked(api.autorizarEnvioVideoAnuncio).mockResolvedValue(AUTORIZACAO as any);
  vi.mocked(api.descartarVideoAnuncio).mockResolvedValue({ descartado: true });
  vi.mocked(api.getEstadoVideoAnuncio).mockResolvedValue({ videoId: 'vid-anuncio-1', estado: 'processando', motivo: null, duracao: null, largura: null, altura: null, pronto: false });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

// ═══════════════════════════════════════════════════════════════════════════
describe('regras do vídeo do anúncio (as mesmas do servidor)', () => {
  it('duração: até 10 s, com meio segundo de folga na medida do navegador e 1 s na do Bunny (inteira)', () => {
    expect(regras.conferirMedidas({ duracao: 10.4 })).toEqual([]);
    expect(regras.conferirMedidas({ duracao: 10.6 })[0].codigo).toBe('duracao');
    expect(regras.conferirMedidas({ duracao: 12 })[0].mensagem).toBe('O vídeo tem 12 s; o limite é 10 s.');
    expect(regras.conferirMedidas({ duracao: 11 }, { duracaoInteira: true })).toEqual([]);
    expect(regras.conferirMedidas({ duracao: 12 }, { duracaoInteira: true })[0].codigo).toBe('duracao');
    // Medida que o navegador não leu não é problema aqui (o servidor confere depois).
    expect(regras.conferirMedidas({ duracao: Infinity })).toEqual([]);
    expect(regras.conferirMedidas({ duracao: null })).toEqual([]);
  });

  // Decisão do Fellipe (13/12/2026): MANTER 10,5 s na tela e 11 s depois da
  // conversão. Os dois limites, exatos, dos dois lados.
  it('decisão 13/12: limite exato da tela 10,5 s (passa) e 10,51 s (não); limite exato do Bunny 11 s (passa) e 11,01 s (não)', () => {
    expect(regras.FOLGA_SEGUNDOS).toBe(0.5);
    expect(regras.FOLGA_SEGUNDOS_BUNNY).toBe(1);
    expect(regras.conferirMedidas({ duracao: 10.5 })).toEqual([]);
    expect(regras.conferirMedidas({ duracao: 10.51 })[0].codigo).toBe('duracao');
    expect(regras.conferirMedidas({ duracao: 11 }, { duracaoInteira: true })).toEqual([]);
    expect(regras.conferirMedidas({ duracao: 11.01 }, { duracaoInteira: true })[0].codigo).toBe('duracao');
    // A folga do Bunny não vale para a medida da tela (e vice-versa).
    expect(regras.conferirMedidas({ duracao: 11 })[0].codigo).toBe('duracao');
  });

  it('proporção: 9:16 (1080x1920, 720x1280, 1088x1920) passa; horizontal, quadrado e 20:9 não; a rotação do celular conta', () => {
    for (const [l, a] of [[1080, 1920], [720, 1280], [1088, 1920], [540, 960]]) expect(regras.conferirMedidas({ largura: l, altura: a })).toEqual([]);
    expect(regras.conferirMedidas({ largura: 1920, altura: 1080 })[0].mensagem).toMatch(/horizontal \(1920x1080\)/);
    expect(regras.conferirMedidas({ largura: 1080, altura: 1080 })[0].codigo).toBe('proporcao');
    expect(regras.conferirMedidas({ largura: 1080, altura: 2400 })[0].mensagem).toMatch(/não está em 9:16 \(1080x2400\)/);
    expect(regras.conferirMedidas({ largura: 1920, altura: 1080, rotacao: 90 })).toEqual([]);
    expect(regras.conferirMedidas({ largura: 1920, altura: 1080, rotacao: -90 })).toEqual([]);
    expect(regras.conferirMedidas({ largura: 1920, altura: 1080, rotacao: 180 })[0].codigo).toBe('proporcao');
  });

  it('tamanho: até 50 MB; formato: MP4, MOV, WebM e MKV, pelo tipo ou pela extensão', () => {
    expect(regras.conferirArquivo({ tamanho: 50 * MB, tipo: 'video/mp4' })).toEqual([]);
    expect(regras.conferirArquivo({ tamanho: 50 * MB + 1, tipo: 'video/mp4' })[0].mensagem).toBe('O arquivo tem 50,0 MB; o limite é 50 MB.');
    expect(regras.conferirArquivo({ tamanho: 0, tipo: 'video/mp4' })[0].codigo).toBe('tamanho');
    expect(regras.conferirArquivo({ tamanho: MB, tipo: 'video/avi' })[0].codigo).toBe('formato');
    expect(regras.tipoDoArquivo({ name: 'a.MOV', type: '' })).toBe('video/quicktime');
    expect(regras.tipoDoArquivo({ name: 'a.mkv', type: 'video/matroska' })).toBe('video/x-matroska');
    expect(regras.tipoDoArquivo({ name: 'a.webm', type: 'video/webm' })).toBe('video/webm');
    expect(regras.tipoDoArquivo({ name: 'a.avi', type: 'video/x-msvideo' })).toBeNull();
    expect(regras.tipoDoArquivo({ name: 'semextensao', type: '' })).toBeNull();
  });

  it('o que tocar: MP4 de 720p quando existe; senão a playlist HLS, com o nível mais alto que cabe em 720x1280', () => {
    expect(regras.escolherArquivoParaTocar({ resolucoes: '240p,360p,720p,1080p', mp4: true })).toBe('play_720p.mp4');
    expect(regras.escolherArquivoParaTocar({ resolucoes: '240p,360p,720p', mp4: false })).toBe('playlist.m3u8');
    expect(regras.escolherArquivoParaTocar({ resolucoes: '240p,360p', mp4: true })).toBe('playlist.m3u8');
    const niveis = [{ width: 360, height: 640 }, { width: 1080, height: 1920 }, { width: 720, height: 1280 }, { width: 480, height: 854 }];
    expect(regras.indiceDoNivelMaximo(niveis)).toBe(2);
    expect(regras.indiceDoNivelMaximo([{ width: 1080, height: 1920 }, { width: 1440, height: 2560 }])).toBe(0);
    expect(regras.indiceDoNivelMaximo([{ width: 1280, height: 720 }, { width: 1920, height: 1080 }])).toBe(0);
    expect(regras.indiceDoNivelMaximo([])).toBe(-1);
    expect(regras.indiceDoNivelMaximo([{}, {}] as any)).toBe(-1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe('envio do vídeo no cadastro (VideoDoAnuncio)', () => {
  function montar(props: Partial<React.ComponentProps<typeof VideoDoAnuncio>> = {}) {
    const onMudar = vi.fn();
    const enviar = vi.fn().mockResolvedValue({ videoId: AUTORIZACAO.videoId, bytes: 1 });
    const lerMedidas = vi.fn().mockResolvedValue(VERTICAL);
    const r = render(<VideoDoAnuncio onMudar={onMudar} enviar={enviar} lerMedidas={lerMedidas} intervaloDeConsultaMs={20} {...props} />);
    return { ...r, onMudar, enviar: (props.enviar as any) ?? enviar, lerMedidas: (props.lerMedidas as any) ?? lerMedidas };
  }
  const escolher = (f: File) => fireEvent.change(screen.getByTestId('anuncio-video-input'), { target: { files: [f] } });

  it('acima de 50 MB: o motivo aparece e nada é enviado (nem a autorização é pedida)', async () => {
    const { enviar, lerMedidas } = montar();
    escolher(arquivo('grande.mp4', 'video/mp4', 50 * MB + 1));
    expect(await screen.findByRole('alert')).toHaveTextContent('O arquivo tem 50,0 MB; o limite é 50 MB.');
    expect(lerMedidas).not.toHaveBeenCalled();
    expect(api.autorizarEnvioVideoAnuncio).not.toHaveBeenCalled();
    expect(enviar).not.toHaveBeenCalled();
  });

  it('formato não aceito (AVI): o motivo aparece e nada é enviado', async () => {
    const { enviar } = montar();
    escolher(arquivo('filme.avi', 'video/x-msvideo', MB));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Formato não aceito/);
    expect(api.autorizarEnvioVideoAnuncio).not.toHaveBeenCalled();
    expect(enviar).not.toHaveBeenCalled();
  });

  it.each([
    ['12 s', { duracao: 12, largura: 1080, altura: 1920 }, 'O vídeo tem 12 s; o limite é 10 s.'],
    ['horizontal', { duracao: 8, largura: 1920, altura: 1080 }, 'O vídeo está na horizontal (1920x1080)'],
  ])('lido do arquivo: %s é recusado antes de enviar e o formulário fica como estava', async (_n, medidas, texto) => {
    const { enviar, onMudar } = montar({ lerMedidas: vi.fn().mockResolvedValue(medidas) });
    escolher(arquivo());
    expect(await screen.findByRole('alert')).toHaveTextContent(texto);
    expect(api.autorizarEnvioVideoAnuncio).not.toHaveBeenCalled();
    expect(enviar).not.toHaveBeenCalled();
    expect(onMudar).toHaveBeenLastCalledWith({ videoId: null, ocupado: false });
  });

  it('arquivo bom: pede a autorização com tamanho, tipo, nome e medidas, envia pelo TUS com ela, e acompanha a conversão até ficar pronto', async () => {
    let terminarEnvio!: () => void;
    const enviar = vi.fn().mockImplementation((o: any) => new Promise<void>(res => { o.aoProgredir(4 * MB, 8 * MB); terminarEnvio = res; }));
    const { onMudar } = montar({ enviar });
    escolher(arquivo());
    await waitFor(() => expect(enviar).toHaveBeenCalledTimes(1));
    expect(api.autorizarEnvioVideoAnuncio).toHaveBeenCalledWith({ tamanho: 8 * MB, tipo: 'video/mp4', nome: 'promo.mp4', duracao: 9.6, largura: 1080, altura: 1920 });
    expect(enviar.mock.calls[0][0]).toMatchObject({ autorizacao: AUTORIZACAO, tipo: 'video/mp4', nome: 'promo.mp4' });
    expect(screen.getByTestId('anuncio-video-progresso')).toHaveTextContent('Enviando: 50% (4,0 de 8,0 MB)');
    // Enquanto envia, o formulário não salva.
    expect(onMudar).toHaveBeenLastCalledWith({ videoId: null, ocupado: true });

    await act(async () => { terminarEnvio(); });
    // Anúncio novo (nada tocando): pode salvar enquanto converte.
    expect(await screen.findByTestId('anuncio-video-processando')).toHaveTextContent('pode salvar o anúncio');
    expect(screen.getByTestId('anuncio-video-processando')).toHaveTextContent('Se o vídeo for recusado, o motivo aparece na lista de anúncios.');
    expect(onMudar).toHaveBeenLastCalledWith({ videoId: 'vid-anuncio-1', ocupado: false });

    vi.mocked(api.getEstadoVideoAnuncio).mockResolvedValue({ videoId: 'vid-anuncio-1', estado: 'pronto', motivo: null, duracao: 10, largura: 1080, altura: 1920, pronto: true, video_url: 'https://cdn.test/vid-anuncio-1/play_720p.mp4?token=t&expires=1', capa_url: null });
    expect(await screen.findByTestId('anuncio-video-pronto')).toHaveTextContent('Vídeo pronto: 10 s, original 1080x1920.');
    expect(api.getEstadoVideoAnuncio).toHaveBeenCalledWith('vid-anuncio-1');
    await waitFor(() => expect(screen.getByTestId('anuncio-video')).toHaveAttribute('src', 'https://cdn.test/vid-anuncio-1/play_720p.mp4?token=t&expires=1'));
    expect(api.descartarVideoAnuncio).not.toHaveBeenCalled();
  });

  it.each([
    ['recusado', 'O vídeo tem 14 s; o limite é 10 s.', /Vídeo recusado depois da conversão: O vídeo tem 14 s/],
    ['erro', 'A conversão do vídeo falhou no Bunny.', /A conversão do vídeo falhou: A conversão do vídeo falhou no Bunny/],
  ])('depois da conversão, %s: o motivo aparece e o formulário fica sem o vídeo', async (estado, motivo, texto) => {
    const { onMudar } = montar();
    escolher(arquivo());
    await screen.findByTestId('anuncio-video-processando');
    vi.mocked(api.getEstadoVideoAnuncio).mockResolvedValue({ videoId: 'vid-anuncio-1', estado: estado as any, motivo, duracao: null, largura: null, altura: null, pronto: false });
    expect(await screen.findByRole('alert')).toHaveTextContent(texto);
    expect(onMudar).toHaveBeenLastCalledWith({ videoId: null, ocupado: false });
    expect(screen.getByText('Escolher vídeo')).toBeInTheDocument();
  });

  it('arquivo que o navegador não consegue ler: envia mesmo assim, sem medidas (o servidor confere depois da conversão)', async () => {
    const { enviar } = montar({ lerMedidas: vi.fn().mockResolvedValue(null) });
    escolher(arquivo('video.mkv', '', 5 * MB));
    await waitFor(() => expect(enviar).toHaveBeenCalledTimes(1));
    expect(api.autorizarEnvioVideoAnuncio).toHaveBeenCalledWith({ tamanho: 5 * MB, tipo: 'video/x-matroska', nome: 'video.mkv', duracao: null, largura: null, altura: null });
  });

  it('o servidor recusa (413): a mensagem dele aparece e nada é enviado', async () => {
    vi.mocked(api.autorizarEnvioVideoAnuncio).mockRejectedValue(Object.assign(new Error('O arquivo tem 60,0 MB; o limite é 50 MB.'), { status: 413 }));
    const { enviar, onMudar } = montar();
    escolher(arquivo());
    expect(await screen.findByRole('alert')).toHaveTextContent('O arquivo tem 60,0 MB; o limite é 50 MB.');
    expect(enviar).not.toHaveBeenCalled();
    expect(onMudar).toHaveBeenLastCalledWith({ videoId: null, ocupado: false });
  });

  it('o envio cai no meio: aviso de conexão e o vídeo pela metade é descartado no servidor', async () => {
    const enviar = vi.fn().mockRejectedValue(new ErroEnvioVideo('rede', 'falha de rede'));
    const { onMudar } = montar({ enviar });
    escolher(arquivo());
    expect(await screen.findByRole('alert')).toHaveTextContent('O envio parou (falha de rede)');
    expect(api.descartarVideoAnuncio).toHaveBeenCalledWith('vid-anuncio-1');
    expect(onMudar).toHaveBeenLastCalledWith({ videoId: null, ocupado: false });
  });

  it('trocar o vídeo enviado neste cadastro descarta o anterior; tirar o vídeo também descarta', async () => {
    const { onMudar } = montar();
    escolher(arquivo());
    await screen.findByTestId('anuncio-video-processando');
    vi.mocked(api.autorizarEnvioVideoAnuncio).mockResolvedValue({ ...AUTORIZACAO, videoId: 'vid-anuncio-2' } as any);
    escolher(arquivo('outro.mp4'));
    await waitFor(() => expect(onMudar).toHaveBeenLastCalledWith({ videoId: 'vid-anuncio-2', ocupado: false }));
    expect(api.descartarVideoAnuncio).toHaveBeenCalledWith('vid-anuncio-1');

    fireEvent.click(screen.getByRole('button', { name: 'Tirar o vídeo' }));
    expect(api.descartarVideoAnuncio).toHaveBeenCalledWith('vid-anuncio-2');
    expect(onMudar).toHaveBeenLastCalledWith({ videoId: null, ocupado: false });
  });

  it('vídeo que o anúncio já tinha salvo: aparece pronto; trocar ou tirar NÃO o descarta (sai quando o anúncio for salvo)', async () => {
    const salvo = { videoId: 'vid-salvo', estado: 'pronto' as const, motivo: null, duracao: 8, largura: 720, altura: 1280, pronto: true, video_url: null, capa_url: null };
    const { onMudar } = montar({ salvo });
    expect(screen.getByTestId('anuncio-video-pronto')).toHaveTextContent('Vídeo pronto: 8 s, original 720x1280.');
    escolher(arquivo());
    // A troca de um vídeo que toca espera o novo ficar pronto (ocupado).
    await waitFor(() => expect(onMudar).toHaveBeenLastCalledWith({ videoId: 'vid-anuncio-1', ocupado: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Tirar o vídeo' }));
    expect(api.descartarVideoAnuncio).toHaveBeenCalledTimes(1);
    expect(api.descartarVideoAnuncio).toHaveBeenCalledWith('vid-anuncio-1');
    expect(api.descartarVideoAnuncio).not.toHaveBeenCalledWith('vid-salvo');
  });

  it('o vídeo novo é recusado depois da conversão: o anúncio volta ao vídeo que tinha salvo', async () => {
    const salvo = { videoId: 'vid-salvo', estado: 'pronto' as const, motivo: null, duracao: 8, largura: 720, altura: 1280, pronto: true };
    const { onMudar } = montar({ salvo });
    escolher(arquivo());
    await screen.findByTestId('anuncio-video-processando');
    vi.mocked(api.getEstadoVideoAnuncio).mockResolvedValue({ videoId: 'vid-anuncio-1', estado: 'recusado', motivo: 'O vídeo está na horizontal (1920x1080).', duracao: null, largura: null, altura: null, pronto: false });
    expect(await screen.findByRole('alert')).toHaveTextContent('O anúncio continua com o vídeo anterior.');
    expect(onMudar).toHaveBeenLastCalledWith({ videoId: 'vid-salvo', ocupado: false });
    expect(screen.getByTestId('anuncio-video-pronto')).toHaveTextContent('8 s, original 720x1280');
  });

  it('anúncio aberto com o vídeo salvo recusado: o motivo aparece e o formulário salva sem ele', async () => {
    const salvo = { videoId: 'vid-ruim', estado: 'recusado' as const, motivo: 'O vídeo tem 30 s; o limite é 10 s.', duracao: 30, largura: 1080, altura: 1920, pronto: false };
    const { onMudar } = montar({ salvo });
    expect(screen.getByRole('alert')).toHaveTextContent('O vídeo deste anúncio não serve: O vídeo tem 30 s; o limite é 10 s.');
    expect(onMudar).toHaveBeenCalledWith({ videoId: null, ocupado: false });
  });

  it('revisão: trocar o vídeo que já toca espera o novo ficar pronto (o anúncio segue com o atual) e libera quando fica', async () => {
    const salvo = { videoId: 'vid-salvo', estado: 'pronto' as const, motivo: null, duracao: 8, largura: 720, altura: 1280, pronto: true, video_url: null, capa_url: null };
    const { onMudar } = montar({ salvo });
    escolher(arquivo());
    expect(await screen.findByTestId('anuncio-video-processando')).toHaveTextContent('O anúncio segue com o vídeo atual; a troca pode ser salva quando a conversão terminar.');
    expect(onMudar).toHaveBeenLastCalledWith({ videoId: 'vid-anuncio-1', ocupado: true });
    vi.mocked(api.getEstadoVideoAnuncio).mockResolvedValue({ videoId: 'vid-anuncio-1', estado: 'pronto', motivo: null, duracao: 9, largura: 1080, altura: 1920, pronto: true, video_url: null, capa_url: null });
    await screen.findByTestId('anuncio-video-pronto');
    expect(onMudar).toHaveBeenLastCalledWith({ videoId: 'vid-anuncio-1', ocupado: false });
  });

  it('revisão: o endereço antigo também conta como vídeo que toca (videoNoAr)', async () => {
    const { onMudar } = montar({ videoNoAr: true });
    escolher(arquivo());
    expect(await screen.findByTestId('anuncio-video-processando')).toHaveTextContent('O anúncio segue com o vídeo atual');
    expect(onMudar).toHaveBeenLastCalledWith({ videoId: 'vid-anuncio-1', ocupado: true });
  });

  it('revisão: "Voltar ao vídeo salvo" descarta o novo e devolve o salvo ao formulário', async () => {
    const salvo = { videoId: 'vid-salvo', estado: 'pronto' as const, motivo: null, duracao: 8, largura: 720, altura: 1280, pronto: true, video_url: null, capa_url: null };
    const { onMudar } = montar({ salvo });
    expect(screen.queryByRole('button', { name: 'Voltar ao vídeo salvo' })).not.toBeInTheDocument();
    escolher(arquivo());
    await screen.findByTestId('anuncio-video-processando');
    fireEvent.click(screen.getByRole('button', { name: 'Voltar ao vídeo salvo' }));
    expect(api.descartarVideoAnuncio).toHaveBeenCalledWith('vid-anuncio-1');
    expect(api.descartarVideoAnuncio).not.toHaveBeenCalledWith('vid-salvo');
    expect(onMudar).toHaveBeenLastCalledWith({ videoId: 'vid-salvo', ocupado: false });
    expect(screen.getByTestId('anuncio-video-pronto')).toHaveTextContent('8 s, original 720x1280');
  });

  it('revisão: a prévia do vídeo pronto não abre: o aviso aparece em vez de um quadro preto calado', async () => {
    const salvo = { videoId: 'vid-salvo', estado: 'pronto' as const, motivo: null, duracao: 8, largura: 720, altura: 1280, pronto: true, video_url: 'https://cdn.test/vid-salvo/play_720p.mp4?token=t&expires=1', capa_url: null };
    montar({ salvo });
    expect(screen.queryByTestId('anuncio-video-previa-falhou')).not.toBeInTheDocument();
    fireEvent.error(screen.getByTestId('anuncio-video'));
    expect(await screen.findByTestId('anuncio-video-previa-falhou')).toHaveTextContent('A prévia não abriu neste navegador.');
  });

  it('fechar o cadastro no meio do envio cancela o envio e descarta o vídeo', async () => {
    let sinal!: AbortSignal;
    // Como o envio de verdade: cancelado pelo sinal, rejeita com "cancelado".
    const enviar = vi.fn().mockImplementation((o: any) => { sinal = o.sinal; return new Promise((_, rej) => o.sinal.addEventListener('abort', () => rej(new ErroEnvioVideo('cancelado', 'Envio cancelado.')))); });
    const { unmount } = montar({ enviar });
    escolher(arquivo());
    await waitFor(() => expect(enviar).toHaveBeenCalled());
    unmount();
    expect(sinal.aborted).toBe(true);
    await act(async () => {});
    expect(api.descartarVideoAnuncio).toHaveBeenCalledTimes(1);
    expect(api.descartarVideoAnuncio).toHaveBeenCalledWith('vid-anuncio-1');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe('anúncio de tela cheia (AdComponent)', () => {
  it('anúncio sem vídeo: igual a antes, a imagem e nenhum vídeo; pede o anúncio da tela cheia', async () => {
    vi.mocked(api.getRandomAd).mockResolvedValue({ _id: 'a1', title: 'Marca', image_url: 'https://x.test/a.png' } as any);
    render(<AdComponent onFinish={vi.fn()} />);
    const img = await screen.findByAltText('Marca');
    expect(img).toHaveAttribute('src', 'https://x.test/a.png');
    expect(img).toHaveClass('w-full', 'h-full', 'object-cover', 'opacity-90');
    expect(screen.queryByTestId('anuncio-video')).not.toBeInTheDocument();
    expect(api.getRandomAd).toHaveBeenCalledWith('tela_cheia');
    expect(api.trackAdImpression).toHaveBeenCalledWith('a1');
  });

  it('vídeo MP4 (o de 720p do Bunny): <video> mudo com a imagem de capa, sem hls.js', async () => {
    vi.mocked(api.getRandomAd).mockResolvedValue({ _id: 'a2', title: 'Com vídeo', image_url: 'https://x.test/capa.png', video_url: 'https://cdn.test/v/play_720p.mp4?token=t&expires=1&token_path=%2Fv%2F' } as any);
    render(<AdComponent onFinish={vi.fn()} />);
    const video = await screen.findByTestId('anuncio-video');
    // O src entra num efeito do player, logo depois de o <video> aparecer.
    await waitFor(() => expect(video).toHaveAttribute('src', 'https://cdn.test/v/play_720p.mp4?token=t&expires=1&token_path=%2Fv%2F'));
    expect(video).toHaveAttribute('poster', 'https://x.test/capa.png');
    expect((video as HTMLVideoElement).muted).toBe(true);
    expect(MockHls).not.toHaveBeenCalled();
  });

  it('decisão 13/12: anúncio antigo com endereço digitado (MP4 ou WebM, sem vídeo enviado) segue tocando no <video>, sem hls.js', async () => {
    for (const [i, src] of ['https://x.test/antigo.mp4', 'https://x.test/antigo.webm'].entries()) {
      vi.mocked(api.getRandomAd).mockResolvedValue({ _id: `old-${i}`, title: 'Antigo', image_url: 'https://x.test/a.png', video_url: src } as any);
      const { unmount } = render(<AdComponent onFinish={vi.fn()} />);
      // O src entra num efeito do player, logo depois de o <video> aparecer.
      await waitFor(() => expect(screen.getByTestId('anuncio-video')).toHaveAttribute('src', src));
      unmount();
    }
    expect(MockHls).not.toHaveBeenCalled();
  });

  it('vídeo HLS: teto de 720x1280 posto ANTES de carregar o primeiro pedaço, e o token vai em cada pedaço', async () => {
    const src = 'https://cdn.test/vid9/playlist.m3u8?token=tk&expires=1900000000&token_path=%2Fvid9%2F';
    vi.mocked(api.getRandomAd).mockResolvedValue({ _id: 'a3', title: 'HLS', video_url: src, capa_url: 'https://cdn.test/vid9/thumbnail.jpg?token=tk' } as any);
    render(<AdComponent onFinish={vi.fn()} />);
    await waitFor(() => expect(MockHls).toHaveBeenCalledTimes(1));
    const hls = hlsInstancias[0];
    expect(hls.cfg.autoStartLoad).toBe(false);
    expect(hls.loadSource).toHaveBeenCalledWith(src);
    // Sem imagem, a capa é a do Bunny.
    expect(screen.getByTestId('anuncio-video')).toHaveAttribute('poster', 'https://cdn.test/vid9/thumbnail.jpg?token=tk');

    act(() => hls.emitir('hlsManifestParsed', { levels: [{ width: 360, height: 640 }, { width: 720, height: 1280 }, { width: 1080, height: 1920 }] }));
    expect(hls.startLoad).toHaveBeenCalledTimes(1);
    expect(hls.tetoNoStartLoad).toBe(1);
    expect(hls.inicioNoStartLoad).toBe(1);

    const xhr = { open: vi.fn() } as any;
    hls.cfg.xhrSetup(xhr, 'https://cdn.test/vid9/720p/video0.ts');
    expect(xhr.open).toHaveBeenCalledWith('GET', 'https://cdn.test/vid9/720p/video0.ts?token=tk&expires=1900000000&token_path=%2Fvid9%2F', true);
  });

  it('vídeo que não toca: com imagem, a imagem; sem imagem nem capa, cartão escuro; o pular aparece do mesmo jeito', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      vi.mocked(api.getRandomAd).mockResolvedValue({ _id: 'a4', title: 'Falha', video_url: 'https://cdn.test/v/playlist.m3u8' } as any);
      const onFinish = vi.fn();
      render(<AdComponent onFinish={onFinish} />);
      await waitFor(() => expect(MockHls).toHaveBeenCalled());
      act(() => hlsInstancias[0].emitir('hlsError', { fatal: true, type: 'networkError' }));
      expect(await screen.findByTestId('anuncio-sem-midia')).toBeInTheDocument();
      expect(hlsInstancias[0].destroy).toHaveBeenCalled();
      await act(async () => { vi.advanceTimersByTime(6000); });
      fireEvent.click(screen.getByRole('button', { name: 'Pular Anúncio' }));
      expect(onFinish).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe('banner do feed (Ads): nunca toca vídeo', () => {
  it('pede o anúncio do banner e mostra a imagem, mesmo quando o anúncio também tem vídeo', async () => {
    vi.mocked(api.getPublicSettings).mockResolvedValue({ adsense_slot_id: '' } as any);
    vi.mocked(api.getRandomAd).mockResolvedValue({ _id: 'b1', title: 'Banner', image_url: 'https://x.test/b.png', video_url: 'https://cdn.test/v/play_720p.mp4' } as any);
    const { container } = render(<Ads />);
    expect(await screen.findByAltText('Banner')).toHaveAttribute('src', 'https://x.test/b.png');
    expect(api.getRandomAd).toHaveBeenCalledWith('banner');
    expect(container.querySelector('video')).toBeNull();
  });

  it('cabeNoLugar: o banner só aceita anúncio com imagem; a tela cheia aceita imagem ou vídeo', () => {
    const soVideo = { video_url: 'https://cdn.test/v.mp4' };
    const soImagem = { image_url: 'https://x.test/a.png' };
    expect(cabeNoLugar(soVideo, 'banner')).toBe(false);
    expect(cabeNoLugar(soVideo, 'tela_cheia')).toBe(true);
    expect(cabeNoLugar(soImagem, 'banner')).toBe(true);
    expect(cabeNoLugar(soImagem, 'tela_cheia')).toBe(true);
    expect(cabeNoLugar({}, 'tela_cheia')).toBe(false);
    expect(cabeNoLugar(null, 'banner')).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe('api.getRandomAd escolhe pelo lugar', () => {
  it('banner: só anúncio com imagem; tela cheia: também o só com vídeo', async () => {
    const real = await vi.importActual<any>('../../services/api');
    const ads = [{ _id: 'so-video', title: 'V', video_url: 'https://cdn.test/v/play_720p.mp4' }];
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json: () => Promise.resolve(ads) }));
    try {
      expect(await real.api.getRandomAd('banner')).toBeNull();
      expect((await real.api.getRandomAd('tela_cheia'))._id).toBe('so-video');
      ads.push({ _id: 'com-imagem', title: 'I', image_url: 'https://x.test/i.png' } as any);
      expect((await real.api.getRandomAd('banner'))._id).toBe('com-imagem');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe('cadastro do anúncio no Painel Admin (AdminDashboard)', () => {
  beforeEach(() => {
    vi.mocked(api.getAdminContent).mockResolvedValue({ series: [] } as any);
    vi.mocked(api.getAdminStats).mockResolvedValue({} as any);
    vi.mocked(api.listChannels).mockResolvedValue([] as any);
    vi.mocked(api.getAdminAprovacoes).mockResolvedValue({ itens: [] } as any);
    vi.mocked(api.getAdminCuradoria).mockResolvedValue({ casos: [], total: 0, graves: 0 } as any);
    vi.mocked(api.getAds).mockResolvedValue([]);
    vi.mocked(api.getAdsReport).mockResolvedValue({ terceiros: { impressions: 0, clicks: 0, ctr: 0, anuncios: [] }, promocao: { impressions: 0, clicks: 0, ctr: 0, anuncios: [] } } as any);
    vi.mocked(lerMedidasDoVideo).mockResolvedValue(VERTICAL);
    vi.mocked(enviarVideoTus).mockResolvedValue({ videoId: AUTORIZACAO.videoId, bytes: 1 } as any);
    vi.mocked(api.createAd).mockImplementation(async (d: any) => ({ _id: 'ad-novo', isActive: true, impressions: 0, clicks: 0, ...d }));
  });

  const abrir = async (ads: any[] = []) => {
    vi.mocked(api.getAds).mockResolvedValue(ads);
    render(<AdminDashboard onLogout={() => {}} currentSubView={ViewMode.ADMIN_ADS} setSubView={() => {}} />);
    await waitFor(() => expect(api.getAds).toHaveBeenCalled());
  };
  const titulo = () => screen.getByText('Título *').parentElement!.querySelector('input') as HTMLInputElement;
  const criar = () => screen.getByRole('button', { name: 'CRIAR ANÚNCIO' });
  const escolherVideo = () => fireEvent.change(screen.getByTestId('anuncio-video-input'), { target: { files: [arquivo()] } });

  it('com vídeo, a imagem é opcional: salva sem imagem e o pedido leva o video_id (o endereço antigo não vai)', async () => {
    await abrir();
    fireEvent.click(screen.getByRole('button', { name: /Novo Anúncio/ }));
    fireEvent.change(titulo(), { target: { value: 'Promo de verão' } });
    expect(screen.getByText('Imagem do Anúncio *')).toBeInTheDocument();
    expect(criar()).toBeDisabled();

    escolherVideo();
    await screen.findByTestId('anuncio-video-processando');
    expect(screen.getByText('Imagem do Anúncio (opcional com vídeo)')).toBeInTheDocument();
    expect(screen.getByText(/Sem imagem, a capa é um quadro do próprio vídeo/)).toBeInTheDocument();
    expect(criar()).toBeEnabled();
    fireEvent.click(criar());

    await waitFor(() => expect(api.createAd).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createAd).mock.calls[0][0]).toMatchObject({ title: 'Promo de verão', image_url: '', video_id: 'vid-anuncio-1', video_url: '' });
    expect(await screen.findByText('Anúncio criado!')).toBeInTheDocument();
    // Fechar depois de salvar não descarta o vídeo do anúncio salvo.
    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));
    expect(api.descartarVideoAnuncio).not.toHaveBeenCalled();
  });

  it('o salvar espera o envio terminar, mesmo com a imagem preenchida', async () => {
    let terminar!: () => void;
    vi.mocked(enviarVideoTus).mockImplementation(() => new Promise<any>(res => { terminar = () => res({ videoId: AUTORIZACAO.videoId, bytes: 1 }); }));
    await abrir();
    fireEvent.click(screen.getByRole('button', { name: /Novo Anúncio/ }));
    fireEvent.change(titulo(), { target: { value: 'Com imagem' } });
    fireEvent.change(screen.getByPlaceholderText('Ou cole uma URL de imagem...'), { target: { value: 'https://x.test/a.png' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Tela Cheia' }));
    expect(criar()).toBeEnabled();
    escolherVideo();
    await waitFor(() => expect(enviarVideoTus).toHaveBeenCalled());
    expect(criar()).toBeDisabled();
    await act(async () => { terminar(); });
    await screen.findByTestId('anuncio-video-processando');
    expect(criar()).toBeEnabled();
  });

  it('o servidor recusa: o motivo aparece (não só "Erro ao salvar anúncio.")', async () => {
    vi.mocked(api.createAd).mockRejectedValue(Object.assign(new Error('O vídeo tem 20 s; o limite é 10 s.'), { status: 400 }));
    await abrir();
    fireEvent.click(screen.getByRole('button', { name: /Novo Anúncio/ }));
    fireEvent.change(titulo(), { target: { value: 'Longo' } });
    escolherVideo();
    await screen.findByTestId('anuncio-video-processando');
    fireEvent.click(criar());
    expect(await screen.findByText('Erro ao salvar anúncio: O vídeo tem 20 s; o limite é 10 s.')).toBeInTheDocument();
  });

  it('fechar sem salvar descarta o vídeo enviado; abrir e fechar um anúncio com vídeo salvo não descarta nada', async () => {
    const salvo = { _id: 'ad-1', title: 'Já tem vídeo', video_id: 'vid-salvo', isActive: true, video: { videoId: 'vid-salvo', estado: 'pronto', motivo: null, duracao: 8, largura: 720, altura: 1280, pronto: true, video_url: null, capa_url: 'https://cdn.test/vid-salvo/thumbnail.jpg?token=t' } };
    await abrir([salvo]);
    fireEvent.click(await screen.findByRole('button', { name: /Novo Anúncio/ }));
    escolherVideo();
    await screen.findByTestId('anuncio-video-processando');
    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));
    expect(api.descartarVideoAnuncio).toHaveBeenCalledWith('vid-anuncio-1');

    vi.mocked(api.descartarVideoAnuncio).mockClear();
    fireEvent.click(screen.getByTitle('Editar'));
    expect(screen.getByTestId('anuncio-video-pronto')).toHaveTextContent('8 s, original 720x1280');
    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));
    expect(api.descartarVideoAnuncio).not.toHaveBeenCalled();
  });

  it('revisão: editar um anúncio que já toca vídeo e trocar o vídeo: o salvar espera o novo ficar pronto, e o pedido não leva o endereço antigo', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const comVideo = { _id: 'ad-1', title: 'Toca', video_id: 'vid-salvo', isActive: true, video: { videoId: 'vid-salvo', estado: 'pronto', motivo: null, duracao: 8, largura: 720, altura: 1280, pronto: true, video_url: null, capa_url: null } };
      vi.mocked(api.updateAd).mockImplementation(async (_id: any, d: any) => ({ ...comVideo, ...d }));
      await abrir([comVideo]);
      fireEvent.click(await screen.findByTitle('Editar'));
      const salvar = () => screen.getByRole('button', { name: 'SALVAR ALTERAÇÕES' });
      expect(salvar()).toBeEnabled();
      escolherVideo();
      expect(await screen.findByTestId('anuncio-video-processando')).toHaveTextContent('O anúncio segue com o vídeo atual');
      expect(salvar()).toBeDisabled();

      vi.mocked(api.getEstadoVideoAnuncio).mockResolvedValue({ videoId: 'vid-anuncio-1', estado: 'pronto', motivo: null, duracao: 9, largura: 1080, altura: 1920, pronto: true, video_url: null, capa_url: null });
      // A consulta é a cada 5 s (o efeito que a agenda pode rodar depois do primeiro avanço).
      for (let i = 0; i < 3 && !screen.queryByTestId('anuncio-video-pronto'); i++) {
        await act(async () => { vi.advanceTimersByTime(5100); });
      }
      await screen.findByTestId('anuncio-video-pronto');
      expect(salvar()).toBeEnabled();
      fireEvent.click(salvar());
      await waitFor(() => expect(api.updateAd).toHaveBeenCalledTimes(1));
      expect(vi.mocked(api.updateAd).mock.calls[0][1]).toMatchObject({ video_id: 'vid-anuncio-1', video_url: '' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('revisão: anúncio com vídeo por endereço antigo: a troca espera, e tirar o vídeo novo devolve o endereço ao formulário', async () => {
    const antigo = { _id: 'ad-2', title: 'Antigo', image_url: 'https://x.test/a.png', video_url: 'https://x.test/antigo.mp4', isActive: true };
    await abrir([antigo]);
    fireEvent.click(await screen.findByTitle('Editar'));
    expect(screen.getByText(/Vídeo por endereço \(cadastro antigo\)/)).toBeInTheDocument();
    escolherVideo();
    expect(await screen.findByTestId('anuncio-video-processando')).toHaveTextContent('O anúncio segue com o vídeo atual');
    expect(screen.getByRole('button', { name: 'SALVAR ALTERAÇÕES' })).toBeDisabled();
    expect(screen.queryByText(/Vídeo por endereço \(cadastro antigo\)/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Tirar o vídeo' }));
    expect(screen.getByText('https://x.test/antigo.mp4')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'SALVAR ALTERAÇÕES' })).toBeEnabled();
  });

  // Decisão do Fellipe (13/12/2026): o campo "URL do Vídeo" fica FORA do
  // cadastro. O anúncio antigo com endereço segue tocando (teste no
  // AdComponent acima e no backend) e o admin consegue TIRAR o endereço.
  it('decisão 13/12: o cadastro não tem mais o campo de URL do vídeo; o endereço antigo aparece só como aviso, e "Tirar" + salvar manda video_url vazio', async () => {
    const antigo = { _id: 'ad-3', title: 'Antigo', image_url: 'https://x.test/a.png', video_url: 'https://x.test/antigo.mp4', isActive: true };
    vi.mocked(api.updateAd).mockImplementation(async (_id: any, d: any) => ({ ...antigo, ...d }));
    await abrir([antigo]);
    fireEvent.click(await screen.findByTitle('Editar'));
    expect(screen.queryByLabelText(/URL do Vídeo/i)).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue('https://x.test/antigo.mp4')).not.toBeInTheDocument();
    expect(screen.getByText(/Vídeo por endereço \(cadastro antigo\)/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Tirar' }));
    expect(screen.queryByText(/Vídeo por endereço \(cadastro antigo\)/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'SALVAR ALTERAÇÕES' }));
    await waitFor(() => expect(api.updateAd).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.updateAd).mock.calls[0][1]).toMatchObject({ title: 'Antigo', image_url: 'https://x.test/a.png', video_url: '' });
  });

  it('decisão 13/12: abrir e salvar o anúncio antigo SEM mexer no vídeo mantém o endereço (ele continua tocando)', async () => {
    const antigo = { _id: 'ad-4', title: 'Antigo', image_url: 'https://x.test/a.png', video_url: 'https://x.test/antigo.webm', isActive: true };
    vi.mocked(api.updateAd).mockImplementation(async (_id: any, d: any) => ({ ...antigo, ...d }));
    await abrir([antigo]);
    fireEvent.click(await screen.findByTitle('Editar'));
    fireEvent.click(screen.getByRole('button', { name: 'SALVAR ALTERAÇÕES' }));
    await waitFor(() => expect(api.updateAd).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.updateAd).mock.calls[0][1]).toMatchObject({ video_url: 'https://x.test/antigo.webm' });
  });

  it('a lista mostra o estado do vídeo, e o anúncio sem imagem usa a capa do Bunny na miniatura', async () => {
    await abrir([
      { _id: 'a', title: 'Convertendo', image_url: 'https://x.test/a.png', video_id: 'v1', isActive: true, video: { videoId: 'v1', estado: 'processando', pronto: false } },
      { _id: 'b', title: 'Pronto sem imagem', video_id: 'v2', isActive: true, video: { videoId: 'v2', estado: 'pronto', pronto: true, capa_url: 'https://cdn.test/v2/thumbnail.jpg?token=t' } },
      { _id: 'c', title: 'Recusado', image_url: 'https://x.test/c.png', video_id: 'v3', isActive: true, video: { videoId: 'v3', estado: 'recusado', motivo: 'O vídeo tem 30 s; o limite é 10 s.', pronto: false } },
      { _id: 'd', title: 'Sem vídeo', image_url: 'https://x.test/d.png', isActive: true },
    ]);
    expect(await screen.findByTestId('anuncio-selo-video-a')).toHaveTextContent('VÍDEO CONVERTENDO');
    expect(screen.getByTestId('anuncio-selo-video-b')).toHaveTextContent('VÍDEO PRONTO');
    expect(screen.getByTestId('anuncio-selo-video-c')).toHaveTextContent('VÍDEO RECUSADO');
    expect(screen.getByTestId('anuncio-selo-video-c')).toHaveAttribute('title', 'O vídeo tem 30 s; o limite é 10 s.');
    // Revisão de 13/12: o motivo também à vista (tooltip não aparece em tela de toque).
    expect(screen.getByTestId('anuncio-motivo-video-c')).toHaveTextContent('O vídeo tem 30 s; o limite é 10 s.');
    expect(screen.queryByTestId('anuncio-motivo-video-a')).not.toBeInTheDocument();
    expect(screen.queryByTestId('anuncio-selo-video-d')).not.toBeInTheDocument();
    expect(screen.getByAltText('Pronto sem imagem')).toHaveAttribute('src', 'https://cdn.test/v2/thumbnail.jpg?token=t');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Revisão de 13/12: a leitura do arquivo DE VERDADE (no resto do arquivo ela é falsa).
describe('lerMedidasDoVideo (utils/medidasDoVideo, a implementação real)', () => {
  function videoFalso(props: Record<string, any>) {
    const ouvintes: Record<string, Function[]> = {};
    const v: any = {
      ...props,
      addEventListener: (e: string, f: Function) => { (ouvintes[e] ||= []).push(f); },
      removeEventListener: (e: string, f: Function) => { ouvintes[e] = (ouvintes[e] || []).filter(x => x !== f); },
      removeAttribute: vi.fn(), load: vi.fn(),
      emitir: (e: string) => (ouvintes[e] || []).slice().forEach(f => f()),
    };
    return v;
  }
  let real: typeof import('../../utils/medidasDoVideo');
  beforeEach(async () => {
    real = await vi.importActual<typeof import('../../utils/medidasDoVideo')>('../../utils/medidasDoVideo');
    (URL as any).createObjectURL = vi.fn(() => 'blob:falso');
    (URL as any).revokeObjectURL = vi.fn();
  });

  it('lê a duração e o tamanho quando o navegador carrega os metadados, e solta o endereço do arquivo', async () => {
    const v = videoFalso({ duration: 9.6, videoWidth: 1080, videoHeight: 1920 });
    const p = real.lerMedidasDoVideo(new Blob(['x']), { criarVideo: () => v });
    v.emitir('loadedmetadata');
    expect(await p).toEqual({ duracao: 9.6, largura: 1080, altura: 1920 });
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:falso');
  });

  it('WebM sem duração no cabeçalho (Infinity) e arquivo só de áudio: devolve só o que mediu', async () => {
    const webm = videoFalso({ duration: Infinity, videoWidth: 720, videoHeight: 1280 });
    const p1 = real.lerMedidasDoVideo(new Blob(['x']), { criarVideo: () => webm });
    webm.emitir('loadedmetadata');
    expect(await p1).toEqual({ duracao: null, largura: 720, altura: 1280 });

    const audio = videoFalso({ duration: 8, videoWidth: 0, videoHeight: 0 });
    const p2 = real.lerMedidasDoVideo(new Blob(['x']), { criarVideo: () => audio });
    audio.emitir('loadedmetadata');
    expect(await p2).toEqual({ duracao: 8, largura: null, altura: null });
  });

  it('o navegador não consegue ler (erro) ou demora demais: null, e o envio segue sem medidas', async () => {
    const quebrado = videoFalso({});
    const p1 = real.lerMedidasDoVideo(new Blob(['x']), { criarVideo: () => quebrado });
    quebrado.emitir('error');
    expect(await p1).toBeNull();

    vi.useFakeTimers();
    try {
      const lento = videoFalso({});
      const p2 = real.lerMedidasDoVideo(new Blob(['x']), { criarVideo: () => lento, tempoLimiteMs: 50 });
      vi.advanceTimersByTime(60);
      expect(await p2).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
