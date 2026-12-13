/**
 * Regras do vídeo do anúncio da Lorflux (fase 8, item 2 da proposta 804486:
 * "Anúncio da Lorflux com vídeo enviado direto no cadastro, tocando no
 * anúncio de tela cheia").
 *
 * FONTE ÚNICA: a tela do cadastro (components/Admin/VideoDoAnuncio.tsx)
 * importa este arquivo pelo Vite, o player (components/VideoAnuncioPlayer.tsx)
 * usa o teto de resolução, e o servidor carrega pelo `import()` dinâmico
 * (services/anuncioVideoService.js). Não copie estas regras para outro
 * arquivo: tela e servidor têm de recusar as mesmas coisas.
 *
 * Combinado com o cliente na 99 (conversa 17847630, 11 e 12/12/2026):
 *  - até 10 segundos;
 *  - sempre vertical 9:16;
 *  - convertido no envio para H.264 em até 720x1280 (quem converte é o Bunny
 *    Stream, como no vídeo do episódio; o anúncio toca a versão de até
 *    720x1280);
 *  - arquivo acima de 50 MB é recusado ANTES da conversão (na tela e no
 *    servidor, antes de o vídeo existir no Bunny).
 *
 * Só funções puras: nada de DOM, rede ou banco.
 */

export const LIMITE_SEGUNDOS = 10;
// O navegador mede a duração com casas decimais: um vídeo exportado com
// "10 s" costuma vir com 10,02 ou 10,04 s (último quadro, áudio). Meio segundo
// de folga para não recusar o que o cliente vê como 10 s.
export const FOLGA_SEGUNDOS = 0.5;
// O Bunny devolve a duração em segundos INTEIROS (campo `length` do vídeo) e
// não diz como arredonda: 1 s de folga, para a conferência depois da conversão
// não recusar o que a tela aceitou antes do envio.
export const FOLGA_SEGUNDOS_BUNNY = 1;

export const LIMITE_MB = 50;
export const LIMITE_BYTES = LIMITE_MB * 1024 * 1024;

export const PROPORCAO = 9 / 16;
// 1080x1920 e 720x1280 são 9:16 exatos; 1088x1920 (alinhamento do H.264)
// fica a 0,7%. 2% de folga; 1080x2400 (20:9 de celular) fica de fora.
export const TOLERANCIA_PROPORCAO = 0.02;

// Teto do que o anúncio toca (lado menor x lado maior).
export const LADO_MENOR_MAXIMO = 720;
export const LADO_MAIOR_MAXIMO = 1280;

export const TIPOS_ACEITOS = ['video/mp4', 'video/quicktime', 'video/webm', 'video/x-matroska'];
const SINONIMOS = { 'video/mkv': 'video/x-matroska', 'video/matroska': 'video/x-matroska' };
const POR_EXTENSAO = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska' };
export const ACCEPT_DO_SELETOR = '.mp4,.m4v,.mov,.webm,.mkv,video/mp4,video/quicktime,video/webm,video/x-matroska';

/**
 * MIME aceito do arquivo, ou null. Alguns navegadores não informam o de .mov e .mkv.
 * @param {{ name?: string, type?: string } | null | undefined} arquivo
 * @returns {string | null}
 */
export function tipoDoArquivo(arquivo) {
  const informado = String((arquivo && arquivo.type) || '').toLowerCase();
  if (TIPOS_ACEITOS.includes(informado)) return informado;
  if (SINONIMOS[informado]) return SINONIMOS[informado];
  const nome = String((arquivo && arquivo.name) || '');
  const ext = nome.includes('.') ? nome.split('.').pop().toLowerCase() : '';
  return POR_EXTENSAO[ext] ?? null;
}

/**
 * "52,4" (MB com uma casa, vírgula).
 * @param {number} bytes
 */
export function emMB(bytes) {
  return (bytes / (1024 * 1024)).toFixed(1).replace('.', ',');
}

function emSegundos(s) {
  return (Math.round(s * 10) / 10).toString().replace('.', ',');
}

/**
 * Antes de qualquer envio: tamanho e formato. Devolve a lista de problemas
 * (vazia = pode enviar), cada um com o código e o texto para o admin.
 * @param {{ tamanho?: number | null, tipo?: string | null }} arquivo
 * @returns {{ codigo: string, mensagem: string }[]}
 */
export function conferirArquivo({ tamanho, tipo }) {
  const problemas = [];
  if (!tipo || !TIPOS_ACEITOS.includes(tipo)) {
    problemas.push({ codigo: 'formato', mensagem: 'Formato não aceito: envie o vídeo em MP4, MOV, WebM ou MKV.' });
  }
  if (!Number.isInteger(tamanho) || tamanho <= 0) {
    problemas.push({ codigo: 'tamanho', mensagem: 'Arquivo vazio ou de tamanho desconhecido.' });
  } else if (tamanho > LIMITE_BYTES) {
    problemas.push({ codigo: 'tamanho', mensagem: `O arquivo tem ${emMB(tamanho)} MB; o limite é ${LIMITE_MB} MB.` });
  }
  return problemas;
}

/**
 * Largura e altura como o vídeo aparece, com a rotação gravada no arquivo (vídeo de celular).
 * @param {{ largura?: number | null, altura?: number | null, rotacao?: number | null }} medidas
 */
export function dimensoesEfetivas({ largura, altura, rotacao }) {
  const r = ((Math.round(Number(rotacao) || 0) % 360) + 360) % 360;
  return r === 90 || r === 270 ? { largura: altura, altura: largura } : { largura, altura };
}

/**
 * Duração e proporção. `duracaoInteira`: a duração veio do Bunny (segundos
 * inteiros), não do navegador. Medida que não se conhece (o navegador não
 * conseguiu ler o arquivo, WebM sem duração no cabeçalho) não gera problema
 * aqui: o servidor confere de novo depois da conversão.
 * @param {{ duracao?: number | null, largura?: number | null, altura?: number | null, rotacao?: number | null }} medidas
 * @param {{ duracaoInteira?: boolean }} [opcoes]
 * @returns {{ codigo: string, mensagem: string }[]}
 */
export function conferirMedidas({ duracao, largura, altura, rotacao }, { duracaoInteira = false } = {}) {
  const problemas = [];
  const d = Number(duracao);
  if (Number.isFinite(d) && d > 0) {
    const limite = LIMITE_SEGUNDOS + (duracaoInteira ? FOLGA_SEGUNDOS_BUNNY : FOLGA_SEGUNDOS);
    if (d > limite) {
      problemas.push({ codigo: 'duracao', mensagem: `O vídeo tem ${emSegundos(d)} s; o limite é ${LIMITE_SEGUNDOS} s.` });
    }
  }
  const l = Number(largura);
  const a = Number(altura);
  if (Number.isFinite(l) && Number.isFinite(a) && l > 0 && a > 0) {
    const ef = dimensoesEfetivas({ largura: l, altura: a, rotacao });
    const razao = ef.largura / ef.altura;
    if (Math.abs(razao - PROPORCAO) / PROPORCAO > TOLERANCIA_PROPORCAO) {
      problemas.push({
        codigo: 'proporcao',
        mensagem: ef.largura >= ef.altura
          ? `O vídeo está na horizontal (${ef.largura}x${ef.altura}); o anúncio de tela cheia é vertical 9:16 (ex.: 1080x1920 ou 720x1280).`
          : `O vídeo não está em 9:16 (${ef.largura}x${ef.altura}); use 9:16, como 1080x1920 ou 720x1280.`,
      });
    }
  }
  return problemas;
}

/**
 * O que o anúncio toca, depois que o Bunny converteu o vídeo para H.264:
 * - o MP4 de reserva de 720p (`play_720p.mp4`), quando a biblioteca gera MP4
 *   e a resolução 720p existe: toca em qualquer navegador sem hls.js;
 * - senão a playlist HLS (`playlist.m3u8`); o player limita a resolução a
 *   720x1280 (indiceDoNivelMaximo).
 * `resolucoes` é o `availableResolutions` do Bunny ("240p,360p,720p").
 * @param {{ resolucoes?: string | null, mp4?: boolean }} video
 * @returns {string}
 */
export function escolherArquivoParaTocar({ resolucoes, mp4 }) {
  const rotulos = String(resolucoes || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  if (mp4 && rotulos.includes('720p')) return 'play_720p.mp4';
  return 'playlist.m3u8';
}

function cabeNoTeto(n) {
  const w = Number(n && n.width);
  const h = Number(n && n.height);
  if (!(w > 0) || !(h > 0)) return null; // medida desconhecida
  return Math.min(w, h) <= LADO_MENOR_MAXIMO && Math.max(w, h) <= LADO_MAIOR_MAXIMO;
}

/**
 * Índice do nível HLS mais alto que cabe em 720x1280 (para o
 * `autoLevelCapping` do hls.js). Se nenhum cabe, o menor. Sem medidas, -1
 * (sem teto).
 * @param {Array<{ width?: number, height?: number }>} niveis
 * @returns {number}
 */
export function indiceDoNivelMaximo(niveis) {
  if (!Array.isArray(niveis) || niveis.length === 0) return -1;
  let melhor = -1;
  let area = -1;
  let menor = -1;
  let areaMenor = Infinity;
  niveis.forEach((n, i) => {
    const cabe = cabeNoTeto(n);
    if (cabe === null) return;
    const a = Number(n.width) * Number(n.height);
    if (a < areaMenor) { areaMenor = a; menor = i; }
    if (cabe && a > area) { area = a; melhor = i; }
  });
  return melhor >= 0 ? melhor : menor;
}
