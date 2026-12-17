
import React, { useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import { Video, User } from '../types';
import { X, ThumbsUp, ThumbsDown, Play, Pause, Volume2, VolumeX, Maximize, Settings, RotateCcw, RotateCw, Subtitles } from 'lucide-react';
import AdComponent from './AdComponent';
import ConteudoBloqueado, { MotivoBloqueio } from './ConteudoBloqueado';
import { api } from '../services/api';
import { isPremiumActive } from '../utils/premium';
import { useT, useI18n } from '../contexts/I18nContext';
import { rotulosDasFaixas } from '../utils/rotulosDeAudio';
import { useProgress } from '../hooks/useProgress';
import { useTelaCheiaNaLeitura } from '../hooks/useTelaCheiaNaLeitura';

interface PlayerProps {
  video: Video;
  user: User | null;
  onClose: () => void;
  // Fase 6: a URL assinada passou a ser recusada (403) para vídeo pago sem
  // assinatura ativa — os convites saem daqui.
  onCriarConta?: () => void;
  onAssinar?: () => void;
  // Fase 7, frente A, item 10: o moderador assiste ao vídeo de um episódio
  // que está na Fila de Aprovação. Em prévia o player não mostra anúncio nem
  // voto, não lê nem grava progresso. Opcional: sem ela nada muda para o
  // público.
  previa?: boolean;
}

const fmt = (s: number) => {
  if (!isFinite(s) || isNaN(s)) return '0:00';
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${sec.toString().padStart(2, '0')}`;
};

// Acima disso, o vídeo já avançou por conta própria (autoplay ou interação) —
// usado para decidir se ainda vale a pena pular para o segundo salvo.
const LIMIAR_SEGUNDOS_PROPRIO = 2;

// Rótulo curto de cada idioma de legenda (nome do idioma na própria língua).
const ROTULO_LEGENDA: Record<string, string> = { pt: 'PT-BR', en: 'English', es: 'Español', zh: '中文' };

const VerticalPlayer: React.FC<PlayerProps> = ({ video, user, onClose, onCriarConta, onAssinar, previa = false }) => {
  const t = useT();
  const { lang } = useI18n();
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [showAd, setShowAd] = useState(!previa && !isPremiumActive(user));
  const [signedSrc, setSignedSrc] = useState<string | null>(null);
  const [playbackError, setPlaybackError] = useState(false);
  // 403 do servidor: conteúdo pago. É oferta, não falha de reprodução — por
  // isso não entra em playbackError ("vídeo indisponível").
  // Quando a LISTA já disse que este viewer não pode assistir (o item veio
  // sem mídia e com `bloqueio`), o convite aparece de saída: não há URL para
  // pedir e não faz sentido mostrar anúncio antes.
  const [bloqueio, setBloqueio] = useState<{ motivo: MotivoBloqueio; obra?: any } | null>(video.bloqueio ?? null);

  const [qualityLevels, setQualityLevels] = useState<any[]>([]);
  const [currentQuality, setCurrentQuality] = useState(-1);
  const [audioTracks, setAudioTracks] = useState<any[]>([]);
  const [currentAudioTrack, setCurrentAudioTrack] = useState(-1);
  const [myVote, setMyVote] = useState<'like' | 'dislike' | null>(null);
  const [isBuffering, setIsBuffering] = useState(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isMuted, setIsMuted] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [showQuality, setShowQuality] = useState(false);

  // Legendas (Fase 7, frente B, item 1). O texto de cada idioma é buscado com o
  // login e entregue ao <track> como Blob: o <track> não manda o token e o CDN
  // pode não mandar CORS. Idiomas disponíveis vêm da lista de episódios.
  const legendas = video.legendas ?? [];
  const [legendaAtiva, setLegendaAtiva] = useState<string | null>(null);
  const [faixasLegenda, setFaixasLegenda] = useState<Record<string, string>>({});
  // O hls.js apaga as cues de TODAS as faixas de texto do <video> sempre que
  // carrega a fonte ou (re)anexa a mídia (TimelineController._cleanTracks). Uma
  // faixa que já estava no DOM nesse momento (legenda do idioma da pessoa,
  // vinda do cache do navegador antes da URL assinada do vídeo) fica vazia para
  // sempre. Subir esta geração remonta os <track> e o navegador relê o texto.
  const [geracaoFaixas, setGeracaoFaixas] = useState(0);
  const faixasRef = useRef<Record<string, string>>({});
  const [telaCheiaDaPagina, setTelaCheiaDaPagina] = useState(false);

  // Tela cheia automática ao abrir o vídeo (extra de 30/11/2026), a MESMA do
  // leitor de quadrinhos (hooks/useTelaCheiaNaLeitura.ts): só em aparelho de
  // toque, pede para a página, o navegador pode recusar (o primeiro toque na
  // tela tenta de novo) e o "voltar" do Android fecha o player de uma vez.
  // Fica ligada também durante o anúncio: o toque que abriu o vídeo é o que o
  // navegador aceita, e o anúncio já passa em tela cheia. Prévia do moderador
  // e convite de conteúdo pago não pedem.
  useTelaCheiaNaLeitura(!previa && !bloqueio, onClose);
  useEffect(() => {
    const aoMudar = () => setTelaCheiaDaPagina(document.fullscreenElement === document.documentElement);
    document.addEventListener('fullscreenchange', aoMudar);
    aoMudar();
    return () => document.removeEventListener('fullscreenchange', aoMudar);
  }, []);

  // video.id é o id do episódio/vídeo em si; o id da série/obra vem em
  // video.seriesId (ver App.tsx). Fallback para video.id cobre chamadores
  // antigos/testes que ainda não preenchem seriesId.
  const { report } = useProgress({
    seriesId: String(video.seriesId ?? video.id ?? ''),
    episodeId: String(video.id ?? ''),
    contentType: video.type,
  });
  // Portão: só grava progresso depois que a restauração terminou (sucesso,
  // sem progresso salvo, ou erro — todo caminho abre o portão). Sem isso, o
  // primeiro timeupdate do vídeo tocando do zero (antes da restauração
  // aplicar currentTime) já agenda um report(~0, ~0); se a resposta de
  // getProgressForEpisode demorar mais que o debounce do useProgress e o
  // usuário sair da tela nesse meio-tempo, o flush do cleanup grava esse
  // quase-zero por cima do progresso real que já existia.
  const restauracaoResolvida = useRef(false);

  useEffect(() => {
    if (previa || !user || !video.id) return;
    api.getMyVote(video.id).then(v => setMyVote(v?.type ?? null));
  }, [video.id, user, previa]);

  // Retoma do segundo salvo assim que o vídeo troca — perto do fim, recomeça:
  // ninguém quer voltar nos créditos. Espera o anúncio fechar: enquanto
  // `showAd` é true o componente retorna só o <AdComponent> (ver
  // `if (showAd) return ...` abaixo) e o <video> nem existe no DOM ainda.
  useEffect(() => {
    if (showAd) return;
    // Prévia do moderador: não há progresso a retomar, e o portão de gravação
    // fica fechado (nada é gravado em nome de quem está só conferindo).
    if (previa) return;
    let cancelado = false;
    (async () => {
      try {
        // Rota dedicada (não o carrossel "Continuar"): esta pergunta é sobre
        // UM episódio, e a lista do carrossel é podada (90 dias, 1 linha por
        // obra, VCine 10-90%, teto de 20 obras) — não serve pra saber se ESTE
        // vídeo tem progresso salvo.
        const meu = await api.getProgressForEpisode(String(video.id));
        const v = videoRef.current;
        if (cancelado) return;
        // Enquanto a resposta não chegava, o vídeo pode ter avançado sozinho
        // (autoplay) ou por interação — nesse caso não pula por cima do que
        // já está tocando (pior perder a restauração do que puxar o vídeo).
        const jaComecouSozinho = !!v && v.currentTime > LIMIAR_SEGUNDOS_PROPRIO;
        if (meu && v && meu.percent < 0.95 && !jaComecouSozinho) {
          v.currentTime = meu.position || 0;
        }
      } catch {
        /* sem progresso salvo */
      } finally {
        // Todo caminho — sucesso, sem progresso, erro — libera a gravação,
        // desde que o componente ainda esteja montado.
        if (!cancelado) restauracaoResolvida.current = true;
      }
    })();
    return () => { cancelado = true; };
  }, [video.id, showAd, previa]);

  useEffect(() => {
    if (showAd) return;
    if (video.bloqueio) return;
    if (video.bunnyVideoId) {
      setPlaybackError(false);
      setBloqueio(null);
      api.getSignedVideoUrl(video.bunnyVideoId)
        .then(url => setSignedSrc(url))
        .catch((e: any) => {
          if (e?.status === 403 && (e.code === 'login_necessario' || e.code === 'assinatura_necessaria')) {
            setBloqueio({ motivo: e.code, obra: e.obra });
            return;
          }
          setPlaybackError(true);
        });
    } else {
      setSignedSrc(video.arquivoUrl);
    }
  }, [showAd]);

  useEffect(() => {
    if (!signedSrc) return;
    initializePlayback();
    return () => { hlsRef.current?.destroy(); };
  }, [signedSrc]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const onPlaying = () => { setIsPlaying(true); setIsBuffering(false); };
    const onPause = () => setIsPlaying(false);
    const onWaiting = () => setIsBuffering(true);
    const onCanPlay = () => setIsBuffering(false);
    const onTimeUpdate = () => {
      setCurrentTime(v.currentTime);
      if (restauracaoResolvida.current && v.duration > 0) report(v.currentTime / v.duration, v.currentTime);
    };
    const onLoaded = () => setDuration(v.duration);
    const onVolume = () => setIsMuted(v.muted);
    v.addEventListener('playing', onPlaying);
    v.addEventListener('pause', onPause);
    v.addEventListener('waiting', onWaiting);
    v.addEventListener('canplay', onCanPlay);
    v.addEventListener('timeupdate', onTimeUpdate);
    v.addEventListener('loadedmetadata', onLoaded);
    v.addEventListener('durationchange', onLoaded);
    v.addEventListener('volumechange', onVolume);
    return () => {
      v.removeEventListener('playing', onPlaying);
      v.removeEventListener('pause', onPause);
      v.removeEventListener('waiting', onWaiting);
      v.removeEventListener('canplay', onCanPlay);
      v.removeEventListener('timeupdate', onTimeUpdate);
      v.removeEventListener('loadedmetadata', onLoaded);
      v.removeEventListener('durationchange', onLoaded);
      v.removeEventListener('volumechange', onVolume);
    };
  }, [showAd]);

  const initializePlayback = () => {
    const v = videoRef.current;
    const src = signedSrc;
    if (!v || !src) return;
    if (src.includes('.m3u8') && Hls.isSupported()) {
      let tokenParam = '';
      let expiresParam = '';
      let tokenPathParam = '';
      try {
        const urlObj = new URL(src);
        tokenParam = urlObj.searchParams.get('token') || '';
        expiresParam = urlObj.searchParams.get('expires') || '';
        tokenPathParam = urlObj.searchParams.get('token_path') || '';
      } catch {}

      const hlsCfg: Record<string, any> = {
        autoStartLoad: true,
        enableWorker: true,
        maxBufferLength: 60,
        maxMaxBufferLength: 120,
      };

      // A mesma regra vale para o vídeo do anúncio (utils/tokenHls.ts): conserto aqui vale lá.
      if (tokenParam && expiresParam) {
        const tpQuery = tokenPathParam ? `&token_path=${encodeURIComponent(tokenPathParam)}` : '';
        hlsCfg.xhrSetup = (xhr: XMLHttpRequest, url: string) => {
          if (!url.includes('token=')) {
            const sep = url.includes('?') ? '&' : '?';
            xhr.open('GET', `${url}${sep}token=${tokenParam}&expires=${expiresParam}${tpQuery}`, true);
          }
        };
      }

      const hls = new Hls(hlsCfg);
      hls.loadSource(src);
      hls.attachMedia(v);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        setQualityLevels(hls.levels);
        v.play().catch(() => {});
      });
      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, (_, data) => {
        setAudioTracks(data.audioTracks || []);
        setCurrentAudioTrack(hls.audioTrack >= 0 ? hls.audioTrack : 0);
      });
      hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, (_, data) => {
        setCurrentAudioTrack(data.id);
      });
      hls.on(Hls.Events.ERROR, (_, data) => {
        if (data.fatal) {
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad();
          else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) { hls.recoverMediaError(); setGeracaoFaixas(g => g + 1); }
        }
      });
      hlsRef.current = hls;
      // loadSource/attachMedia acima já passaram por cima das faixas de legenda.
      setGeracaoFaixas(g => g + 1);
    } else if (src.includes('.m3u8') && v.canPlayType('application/vnd.apple.mpegurl')) {
      v.src = src;
      v.addEventListener('loadedmetadata', () => {
        const at = (v as any).audioTracks;
        if (at && at.length > 1) {
          const tracks: any[] = [];
          for (let i = 0; i < at.length; i++) {
            tracks.push({ id: i, name: at[i].label || at[i].language, lang: at[i].language });
          }
          setAudioTracks(tracks);
          setCurrentAudioTrack(0);
        }
      }, { once: true });
      v.play().catch(() => {});
    } else {
      v.src = src;
      v.play().catch(() => {});
    }
  };

  const escolherLegenda = async (idioma: string | null) => {
    if (idioma === null) { setLegendaAtiva(null); return; }
    if (!faixasRef.current[idioma]) {
      try {
        const texto = await api.getLegendaTexto(String(video.id), idioma);
        const blobUrl = URL.createObjectURL(new Blob([texto], { type: 'text/vtt' }));
        faixasRef.current = { ...faixasRef.current, [idioma]: blobUrl };
        setFaixasLegenda(faixasRef.current);
      } catch {
        // Legenda que não carrega não derruba o vídeo: segue sem ela.
        return;
      }
    }
    setLegendaAtiva(idioma);
  };

  // Idioma da pessoa já selecionado, se o episódio tiver legenda nele.
  const legendasChave = legendas.join(',');
  useEffect(() => {
    if (showAd) return;
    if (legendas.includes(lang)) escolherLegenda(lang);
    else setLegendaAtiva(null);
  }, [video.id, showAd, lang, legendasChave]);

  // Liga só a faixa escolhida (as outras ficam escondidas).
  useEffect(() => {
    const lista = videoRef.current?.textTracks;
    if (!lista) return;
    for (let i = 0; i < lista.length; i++) {
      lista[i].mode = lista[i].language === legendaAtiva ? 'showing' : 'hidden';
    }
  }, [legendaAtiva, faixasLegenda, showAd, geracaoFaixas]);

  useEffect(() => () => {
    Object.values(faixasRef.current).forEach(u => { try { URL.revokeObjectURL(u); } catch { /* já liberado */ } });
    faixasRef.current = {};
    // O estado também: sem isso o <track> do episódio novo ficava apontando
    // para o blob já revogado até a legenda nova chegar (revisão da fase 7, B2).
    setFaixasLegenda({});
  }, [video.id]);

  useEffect(() => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    if (isPlaying) {
      hideTimer.current = setTimeout(() => setShowControls(false), 3000);
    } else {
      setShowControls(true);
    }
  }, [isPlaying]);

  const revealControls = () => {
    setShowControls(true);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    if (videoRef.current && !videoRef.current.paused) {
      hideTimer.current = setTimeout(() => setShowControls(false), 3000);
    }
  };

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) v.play().catch(() => {});
    else v.pause();
  };

  const skip = (secs: number) => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = Math.max(0, Math.min(v.duration || 0, v.currentTime + secs));
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = Number(e.target.value);
    setCurrentTime(v.currentTime);
  };

  const toggleMute = () => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = !v.muted;
  };

  const toggleFullscreen = () => {
    const el = containerRef.current;
    if (!el) return;
    if (!document.fullscreenElement) { try { Promise.resolve(el.requestFullscreen()).catch(() => {}); } catch { /* navegador recusou */ } }
    else document.exitFullscreen().catch(() => {});
  };

  const changeQuality = (level: number) => {
    if (!hlsRef.current) return;
    hlsRef.current.currentLevel = level;
    setCurrentQuality(level);
  };

  const changeAudioTrack = (id: number) => {
    if (hlsRef.current) {
      hlsRef.current.audioTrack = id;
      setCurrentAudioTrack(id);
    } else if (videoRef.current) {
      const at = (videoRef.current as any).audioTracks;
      if (at) {
        for (let i = 0; i < at.length; i++) at[i].enabled = (i === id);
        setCurrentAudioTrack(id);
      }
    }
  };

  const handleVote = async (type: 'like' | 'dislike') => {
    if (!user) return;
    try {
      if (myVote === type) { await api.removeVote(video.id); setMyVote(null); }
      else { await api.vote(video.id, type); setMyVote(type); }
    } catch {}
  };

  // Antes do anúncio: quem não pode assistir não deve ver publicidade primeiro.
  if (bloqueio) {
    return (
      <ConteudoBloqueado
        motivo={bloqueio.motivo}
        obra={bloqueio.obra ?? { title: video.titulo, cover_image: video.thumbnailUrl }}
        onCriarConta={() => (onCriarConta ? onCriarConta() : onClose())}
        onAssinar={() => (onAssinar ? onAssinar() : onClose())}
        onClose={onClose}
      />
    );
  }

  if (showAd) return <AdComponent onFinish={() => setShowAd(false)} />;

  if (playbackError) {
    return (
      <div className="fixed inset-0 z-[1000] bg-black flex flex-col items-center justify-center p-10 text-center">
        <h2 className="text-3xl font-black text-white mb-4 italic">{t('player.unavailable')}</h2>
        <p className="text-zinc-500 mb-8">{t('player.unavailableHint')}</p>
        <button onClick={onClose} className="px-12 py-4 bg-rose-600 text-white font-black rounded-2xl">{t('player.back')}</button>
      </div>
    );
  }

  const hasMultiAudio = audioTracks.length > 1;
  // Um nome por faixa, nunca dois botões iguais (utils/rotulosDeAudio.ts).
  const rotulosDeAudio = rotulosDasFaixas(audioTracks, video.hlsAudioLabels, n => `${t('player.track')} ${n}`);
  const hasQuality = qualityLevels.length > 0;
  const pct = duration > 0 ? (currentTime / duration) * 100 : 0;

  return (
    <div
      ref={containerRef}
      className="fixed inset-0 z-[1000] bg-black flex items-center justify-center"
      onMouseMove={revealControls}
      onTouchStart={revealControls}
    >
      <video
        ref={videoRef}
        className="player-video w-full h-full object-contain"
        playsInline
        onClick={() => { revealControls(); togglePlay(); }}
      >
        {legendas.filter(l => faixasLegenda[l]).map(l => (
          <track key={`${l}-${geracaoFaixas}`} kind="subtitles" srcLang={l} label={ROTULO_LEGENDA[l] ?? l} src={faixasLegenda[l]} default={l === legendaAtiva} />
        ))}
      </video>

      {isBuffering && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <div className="w-12 h-12 border-4 border-white/20 border-t-white rounded-full animate-spin" />
        </div>
      )}

      {/* Top bar */}
      <div
        className={`absolute top-0 left-0 right-0 flex items-start justify-between px-4 transition-opacity duration-300 ${showControls ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
        style={{ paddingTop: 'max(env(safe-area-inset-top, 0px), 48px)' }}
      >
        <button onClick={onClose} aria-label="Fechar" className="p-3 bg-black/50 backdrop-blur-sm rounded-full border border-white/10 text-white">
          <X size={22} />
        </button>

        <div className="flex gap-2 flex-wrap justify-end">
          {hasMultiAudio && (
            <div className="flex gap-1 bg-black/50 backdrop-blur-sm rounded-full border border-white/10 p-1">
              {audioTracks.map((track, i) => (
                <button
                  key={track.id ?? i}
                  onClick={() => changeAudioTrack(track.id ?? i)}
                  className={`text-[10px] font-black px-3 py-1.5 rounded-full transition-all ${currentAudioTrack === (track.id ?? i) ? 'bg-rose-600 text-white' : 'text-white/70 hover:text-white'}`}
                >
                  {rotulosDeAudio[i]}
                </button>
              ))}
            </div>
          )}

          {legendas.length > 0 && (
            <div role="group" aria-label={t('player.subtitles')} className="flex items-center gap-1 bg-black/50 backdrop-blur-sm rounded-full border border-white/10 p-1">
              <Subtitles size={14} className="ml-2 text-white/60" aria-hidden="true" />
              <button
                onClick={() => escolherLegenda(null)}
                aria-pressed={legendaAtiva === null}
                className={`text-[10px] font-black px-3 py-1.5 rounded-full transition-all ${legendaAtiva === null ? 'bg-rose-600 text-white' : 'text-white/70 hover:text-white'}`}
              >
                {t('player.subtitlesOff')}
              </button>
              {legendas.map(l => (
                <button
                  key={l}
                  onClick={() => escolherLegenda(l)}
                  aria-pressed={legendaAtiva === l}
                  className={`text-[10px] font-black px-3 py-1.5 rounded-full transition-all ${legendaAtiva === l ? 'bg-rose-600 text-white' : 'text-white/70 hover:text-white'}`}
                >
                  {ROTULO_LEGENDA[l] ?? l}
                </button>
              ))}
            </div>
          )}

          {user && !previa && (
            <>
              <button
                onClick={() => handleVote('like')}
                aria-label={t('reader.like')}
                className={`p-3 rounded-full border backdrop-blur-sm transition-all ${myVote === 'like' ? 'bg-rose-600 border-rose-500 text-white' : 'bg-black/50 border-white/10 text-zinc-300'}`}
              >
                <ThumbsUp size={18} fill={myVote === 'like' ? 'currentColor' : 'none'} />
              </button>
              <button
                onClick={() => handleVote('dislike')}
                aria-label={t('reader.dislike')}
                className={`p-3 rounded-full border backdrop-blur-sm transition-all ${myVote === 'dislike' ? 'bg-zinc-600 border-zinc-500 text-white' : 'bg-black/50 border-white/10 text-zinc-300'}`}
              >
                <ThumbsDown size={18} fill={myVote === 'dislike' ? 'currentColor' : 'none'} />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Bottom controls */}
      <div
        className={`absolute bottom-0 left-0 right-0 transition-opacity duration-300 ${showControls ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
        style={{ paddingBottom: 'max(env(safe-area-inset-bottom, 0px), 16px)' }}
      >
        <div className="bg-gradient-to-t from-black/95 via-black/60 to-transparent pt-20 px-4 pb-4">
          <div className="mb-4">
            <h2 className="text-white font-black text-base leading-tight drop-shadow">{video.titulo}</h2>
            {video.descricao && <p className="text-zinc-400 text-xs line-clamp-1 mt-0.5">{video.descricao}</p>}
          </div>

          {showQuality && hasQuality && (
            <div className="mb-3 bg-black/80 backdrop-blur-md rounded-2xl px-4 py-3">
              <div className="text-[10px] font-black uppercase tracking-widest text-zinc-500 mb-2">{t('player.quality')}</div>
              <div className="flex gap-2 flex-wrap">
                <button onClick={() => changeQuality(-1)} className={`text-xs font-bold px-3 py-1.5 rounded-lg transition-all ${currentQuality === -1 ? 'bg-rose-600 text-white' : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'}`}>{t('player.auto')}</button>
                {qualityLevels.map((q, i) => (
                  <button key={i} onClick={() => changeQuality(i)} className={`text-xs font-bold px-3 py-1.5 rounded-lg transition-all ${currentQuality === i ? 'bg-rose-600 text-white' : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'}`}>{q.height}p</button>
                ))}
              </div>
            </div>
          )}

          <div className="relative mb-3">
            <input
              type="range" min={0} max={duration || 0} step={0.1} value={currentTime}
              onChange={handleSeek} onClick={e => e.stopPropagation()}
              className="w-full h-1 appearance-none rounded-full cursor-pointer focus:outline-none"
              style={{ background: `linear-gradient(to right, #E11D48 ${pct}%, rgba(255,255,255,0.2) ${pct}%)` }}
            />
          </div>

          <div className="flex items-center gap-2">
            <span className="text-white/60 text-xs font-mono tabular-nums min-w-[80px]">
              {fmt(currentTime)}&nbsp;/&nbsp;{fmt(duration)}
            </span>
            <div className="flex-1" />
            <button onClick={() => skip(-10)} className="text-white/80 hover:text-white transition-colors p-1"><RotateCcw size={20} /></button>
            <button onClick={togglePlay} className="text-white p-1">
              {isPlaying ? <Pause size={30} fill="white" strokeWidth={0} /> : <Play size={30} fill="white" strokeWidth={0} />}
            </button>
            <button onClick={() => skip(10)} className="text-white/80 hover:text-white transition-colors p-1"><RotateCw size={20} /></button>
            <div className="flex-1" />
            <button onClick={toggleMute} className="text-white/80 hover:text-white transition-colors p-1">
              {isMuted ? <VolumeX size={20} /> : <Volume2 size={20} />}
            </button>
            {hasQuality && (
              <button onClick={() => setShowQuality(q => !q)} className={`transition-colors p-1 ${showQuality ? 'text-rose-500' : 'text-white/80 hover:text-white'}`}>
                <Settings size={20} />
              </button>
            )}
            {/* Com a PÁGINA já em tela cheia (celular), sair por aqui fecharia o
                player (é o "voltar" do hook): o botão só aparece quando serve. */}
            {!telaCheiaDaPagina && (
              <button onClick={toggleFullscreen} aria-label="Tela cheia" className="text-white/80 hover:text-white transition-colors p-1"><Maximize size={20} /></button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default VerticalPlayer;
