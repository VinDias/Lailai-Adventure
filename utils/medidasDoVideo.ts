/**
 * Duração e tamanho (largura x altura) de um vídeo escolhido no computador,
 * lidos pelo próprio navegador antes do envio (fase 8, item 2: o cadastro do
 * anúncio recusa o que passa de 10 s ou não é 9:16 sem enviar nada).
 *
 * Nem todo arquivo o navegador consegue ler (MKV no Chrome, por exemplo, ou
 * WebM gravado sem a duração no cabeçalho): nesses casos a medida volta
 * `null` e o servidor confere de novo, com as medidas do Bunny, depois da
 * conversão. Nunca trava: há um tempo limite.
 */
export interface MedidasDoVideo {
  duracao: number | null;
  largura: number | null;
  altura: number | null;
}

interface Opcoes {
  /** Para os testes: um <video> falso. */
  criarVideo?: () => HTMLVideoElement;
  tempoLimiteMs?: number;
}

const positivo = (n: number) => (Number.isFinite(n) && n > 0 ? n : null);

export function lerMedidasDoVideo(arquivo: Blob, { criarVideo, tempoLimiteMs = 10000 }: Opcoes = {}): Promise<MedidasDoVideo | null> {
  return new Promise(resolve => {
    let url: string | null = null;
    let video: HTMLVideoElement;
    try {
      video = criarVideo ? criarVideo() : document.createElement('video');
      url = URL.createObjectURL(arquivo);
    } catch {
      resolve(null);
      return;
    }
    let terminou = false;
    let limite: ReturnType<typeof setTimeout> | undefined;
    const fim = (r: MedidasDoVideo | null) => {
      if (terminou) return;
      terminou = true;
      clearTimeout(limite);
      video.removeEventListener('loadedmetadata', aoLer);
      video.removeEventListener('error', aoFalhar);
      try { video.removeAttribute('src'); video.load(); } catch { /* jsdom */ }
      if (url) { try { URL.revokeObjectURL(url); } catch { /* jsdom */ } }
      resolve(r);
    };
    const aoLer = () => {
      const r = { duracao: positivo(video.duration), largura: positivo(video.videoWidth), altura: positivo(video.videoHeight) };
      fim(r.duracao === null && r.largura === null ? null : r);
    };
    const aoFalhar = () => fim(null);
    limite = setTimeout(() => fim(null), tempoLimiteMs);
    video.addEventListener('loadedmetadata', aoLer);
    video.addEventListener('error', aoFalhar);
    video.preload = 'metadata';
    video.muted = true;
    video.src = url;
  });
}
