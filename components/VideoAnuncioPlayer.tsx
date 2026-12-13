import React, { useEffect, useRef } from 'react';
import Hls from 'hls.js';
import { indiceDoNivelMaximo } from '../shared/regrasVideoAnuncio.mjs';
import { xhrSetupComToken } from '../utils/tokenHls';

/**
 * Vídeo do anúncio de tela cheia (fase 8, item 2), também usado na prévia do
 * cadastro. O servidor manda o que tocar (services/anuncioVideoService.js):
 * - MP4 (o de 720p do Bunny, ou o endereço antigo digitado): toca direto;
 * - playlist HLS (`.m3u8`, quando a biblioteca não gera MP4): hls.js, com a
 *   resolução limitada a 720x1280 (combinado com o cliente) e o token repetido
 *   nos pedidos de cada pedaço. No Safari, que toca HLS sozinho, vai direto.
 * Qualquer falha que impeça tocar chama `onError` (o anúncio mostra a imagem).
 */
interface Props {
  src: string;
  poster?: string;
  muted: boolean;
  className?: string;
  onPlaying?: () => void;
  onError?: () => void;
}

const VideoAnuncioPlayer: React.FC<Props> = ({ src, poster, muted, className, onPlaying, onError }) => {
  const ref = useRef<HTMLVideoElement>(null);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  useEffect(() => {
    const v = ref.current;
    if (!v || !src) return;
    if (!(src.includes('.m3u8') && Hls.isSupported())) {
      v.src = src;
      return;
    }
    // autoStartLoad desligado: o teto de 720x1280 entra ANTES do primeiro
    // pedaço, senão o primeiro poderia vir na resolução maior.
    const cfg: Record<string, any> = { autoStartLoad: false, enableWorker: true, maxBufferLength: 15 };
    const xhrSetup = xhrSetupComToken(src);
    if (xhrSetup) cfg.xhrSetup = xhrSetup;
    let hls: Hls | null = new Hls(cfg);
    hls.on(Hls.Events.MANIFEST_PARSED, (_e: any, data: any) => {
      if (!hls) return;
      const teto = indiceDoNivelMaximo(data?.levels ?? hls.levels ?? []);
      if (teto >= 0) {
        hls.autoLevelCapping = teto;
        hls.startLevel = teto;
      }
      hls.startLoad();
      const p = v.play?.();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    });
    hls.on(Hls.Events.ERROR, (_e: any, data: any) => {
      if (!data?.fatal) return;
      hls?.destroy();
      hls = null;
      onErrorRef.current?.();
    });
    hls.loadSource(src);
    hls.attachMedia(v);
    return () => { hls?.destroy(); hls = null; };
  }, [src]);

  useEffect(() => {
    if (ref.current) ref.current.muted = muted;
  }, [muted]);

  return (
    <video
      ref={ref}
      data-testid="anuncio-video"
      poster={poster}
      className={className}
      autoPlay
      muted={muted}
      playsInline
      onPlaying={onPlaying}
      onError={() => onErrorRef.current?.()}
    />
  );
};

export default VideoAnuncioPlayer;
