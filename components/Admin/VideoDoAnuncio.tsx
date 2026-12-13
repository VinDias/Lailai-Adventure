import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../services/api';
import type { EstadoVideoAnuncio } from '../../services/api';
import { enviarVideoTus, ErroEnvioVideo } from '../../utils/envioVideoTus';
import type { OpcoesEnvioTus } from '../../utils/envioVideoTus';
import { lerMedidasDoVideo } from '../../utils/medidasDoVideo';
import type { MedidasDoVideo } from '../../utils/medidasDoVideo';
import {
  tipoDoArquivo, conferirArquivo, conferirMedidas,
  LIMITE_MB, LIMITE_SEGUNDOS, ACCEPT_DO_SELETOR,
} from '../../shared/regrasVideoAnuncio.mjs';
import VideoAnuncioPlayer from '../VideoAnuncioPlayer';

/**
 * Vídeo do anúncio no cadastro do Painel Admin (fase 8, item 2 da proposta
 * 804486). O arquivo vai DIRETO do navegador ao Bunny Stream
 * (utils/envioVideoTus.ts, o mesmo envio do vídeo do episódio do autor), com
 * a autorização curta que o servidor dá só ao admin.
 *
 * Antes de enviar, a tela confere o que dá para conferir no próprio arquivo:
 * formato e tamanho (acima de 50 MB nada sobe) e, quando o navegador consegue
 * ler, a duração (até 10 s) e a proporção (9:16). As regras são as do servidor
 * (shared/regrasVideoAnuncio.mjs), que confere de novo antes de autorizar e,
 * depois da conversão, com as medidas do Bunny.
 *
 * O formulário recebe por `onMudar` o vídeo que vai no anúncio (`videoId`,
 * null = sem vídeo) e se o salvar precisa esperar (`ocupado`): enquanto o
 * arquivo sobe e, quando o anúncio já toca um vídeo (`videoNoAr`), enquanto
 * o novo converte. A troca só se salva com o novo pronto: o vídeo que toca é
 * apagado ao salvar, e o novo ainda pode ser recusado na conversão (o
 * servidor confere o mesmo, routes/ads.js). Vídeo enviado aqui e trocado ou
 * tirado antes de salvar é descartado no servidor; o que o anúncio já tinha
 * salvo só sai quando o formulário é salvo.
 */

export const INTERVALO_DE_CONSULTA_MS = 5000;
const MB = 1024 * 1024;

type Etapa = 'vazio' | 'conferindo' | 'enviando' | 'processando' | 'pronto';

export interface MudancaDoVideo {
  videoId: string | null;
  ocupado: boolean;
}

interface Props {
  /** O vídeo que o anúncio tem salvo (ao editar), como veio da lista. */
  salvo?: EstadoVideoAnuncio | null;
  /**
   * O anúncio salvo já toca um vídeo: o salvo pronto (o padrão) ou um
   * endereço antigo digitado. A troca espera o vídeo novo ficar pronto.
   */
  videoNoAr?: boolean;
  onMudar: (mudanca: MudancaDoVideo) => void;
  /** Para os testes: o envio ao Bunny e a leitura do arquivo são falsos. */
  enviar?: (opcoes: OpcoesEnvioTus) => Promise<unknown>;
  lerMedidas?: (arquivo: File) => Promise<MedidasDoVideo | null>;
  intervaloDeConsultaMs?: number;
}

const FALHOU = ['recusado', 'erro'];

function etapaDe(v: EstadoVideoAnuncio | null): Etapa {
  if (!v || FALHOU.includes(v.estado)) return 'vazio';
  return v.estado === 'pronto' ? 'pronto' : 'processando';
}

const emSegundos = (s: number) => (Math.round(s * 10) / 10).toString().replace('.', ',');

const VideoDoAnuncio: React.FC<Props> = ({ salvo = null, videoNoAr, onMudar, enviar = enviarVideoTus, lerMedidas = lerMedidasDoVideo, intervaloDeConsultaMs = INTERVALO_DE_CONSULTA_MS }) => {
  const salvoValido = salvo && !FALHOU.includes(salvo.estado) ? salvo : null;
  const noAr = videoNoAr ?? salvo?.estado === 'pronto';
  /** Este vídeo troca um que já toca: o salvar espera ele ficar pronto. */
  const trocaEspera = (id: string | null | undefined) => Boolean(id) && noAr && id !== salvo?.videoId;
  const [previaFalhou, setPreviaFalhou] = useState<string | null>(null);
  const [video, setVideo] = useState<EstadoVideoAnuncio | null>(salvoValido);
  const [etapa, setEtapa] = useState<Etapa>(etapaDe(salvoValido));
  const [erro, setErro] = useState<string | null>(salvo && FALHOU.includes(salvo.estado) ? `O vídeo deste anúncio não serve: ${salvo.motivo || 'a conversão falhou'}. Escolha outro vídeo.` : null);
  const [progresso, setProgresso] = useState<{ enviados: number; total: number } | null>(null);
  const abortar = useRef<AbortController | null>(null);
  const emEnvio = useRef<string | null>(null);
  const enviadosAqui = useRef<Set<string>>(new Set());
  const vivo = useRef(true);
  const videoRef = useRef(video);
  videoRef.current = video;
  const onMudarRef = useRef(onMudar);
  onMudarRef.current = onMudar;

  useEffect(() => {
    vivo.current = true;
    // O anúncio tinha um vídeo que não serve mais: o formulário salva sem ele.
    if (salvo && FALHOU.includes(salvo.estado)) onMudarRef.current({ videoId: null, ocupado: false });
    return () => {
      vivo.current = false;
      abortar.current?.abort();
      // Fechou o cadastro no meio do envio: o vídeo pela metade sai do Bunny (uma vez só).
      if (emEnvio.current) {
        enviadosAqui.current.delete(emEnvio.current);
        api.descartarVideoAnuncio(emEnvio.current).catch(() => {});
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const descartarSeForDaqui = (id: string | null | undefined) => {
    if (id && enviadosAqui.current.has(id)) {
      enviadosAqui.current.delete(id);
      api.descartarVideoAnuncio(id).catch(() => {});
    }
  };

  /** O vídeo novo falhou: o formulário volta ao que tinha antes (o salvo, se ainda serve). */
  const voltarPara = (anterior: EstadoVideoAnuncio | null) => {
    setVideo(anterior);
    setEtapa(etapaDe(anterior));
    setProgresso(null);
    onMudarRef.current({ videoId: anterior && !FALHOU.includes(anterior.estado) ? anterior.videoId : null, ocupado: false });
  };

  // Enquanto o Bunny converte, pergunta ao servidor de tempos em tempos.
  const videoId = video?.videoId ?? null;
  useEffect(() => {
    if (etapa !== 'processando' || !videoId) return;
    let cancelado = false;
    let timer: ReturnType<typeof setTimeout>;
    const consultar = async () => {
      try {
        const r = await api.getEstadoVideoAnuncio(videoId);
        if (cancelado) return;
        if (r.estado === 'pronto') { setVideo(r); setEtapa('pronto'); onMudarRef.current({ videoId, ocupado: false }); return; }
        if (FALHOU.includes(r.estado)) {
          const anterior = salvoValido && salvoValido.videoId !== videoId ? salvoValido : null;
          enviadosAqui.current.delete(videoId);
          setErro(r.estado === 'recusado'
            ? `Vídeo recusado depois da conversão: ${r.motivo || ''}${anterior ? ' O anúncio continua com o vídeo anterior.' : ''}`
            : `A conversão do vídeo falhou: ${r.motivo || ''}${anterior ? ' O anúncio continua com o vídeo anterior.' : ''}`);
          voltarPara(anterior);
          return;
        }
      } catch {
        // Falha de rede na consulta: tenta de novo na próxima volta.
      }
      if (!cancelado) timer = setTimeout(consultar, intervaloDeConsultaMs);
    };
    timer = setTimeout(consultar, intervaloDeConsultaMs);
    return () => { cancelado = true; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [etapa, videoId, intervaloDeConsultaMs]);

  const escolher = useCallback(async (arquivo: File | null) => {
    if (!arquivo) return;
    setErro(null);
    const anterior = videoRef.current;
    const tipo = tipoDoArquivo(arquivo);
    const doArquivo = conferirArquivo({ tamanho: arquivo.size, tipo });
    if (doArquivo.length > 0) { setErro(doArquivo.map(p => p.mensagem).join(' ')); return; }

    setEtapa('conferindo');
    onMudarRef.current({ videoId: anterior?.videoId ?? null, ocupado: true });
    let medidas: MedidasDoVideo | null = null;
    try { medidas = await lerMedidas(arquivo); } catch { medidas = null; }
    if (!vivo.current) return;
    if (medidas) {
      const dasMedidas = conferirMedidas(medidas);
      if (dasMedidas.length > 0) { setErro(dasMedidas.map(p => p.mensagem).join(' ')); voltarPara(anterior); return; }
    }

    setProgresso({ enviados: 0, total: arquivo.size });
    setEtapa('enviando');
    const controle = new AbortController();
    abortar.current = controle;
    let novoId: string | null = null;
    try {
      // O servidor confere tamanho, formato e as medidas lidas antes de criar o vídeo no Bunny.
      const autorizacao = await api.autorizarEnvioVideoAnuncio({
        tamanho: arquivo.size, tipo: tipo as string, nome: arquivo.name,
        duracao: medidas?.duracao ?? null, largura: medidas?.largura ?? null, altura: medidas?.altura ?? null,
      });
      novoId = autorizacao.videoId;
      emEnvio.current = novoId;
      enviadosAqui.current.add(novoId);
      await enviar({
        arquivo,
        nome: arquivo.name,
        tipo: tipo as string,
        autorizacao,
        aoProgredir: (enviados, total) => { if (vivo.current) setProgresso({ enviados, total }); },
        sinal: controle.signal,
      });
      emEnvio.current = null;
      if (!vivo.current) return;
      // O vídeo que este cadastro tinha enviado antes (e não foi salvo) sai.
      if (anterior && anterior.videoId !== novoId) descartarSeForDaqui(anterior.videoId);
      const novo: EstadoVideoAnuncio = {
        videoId: novoId, estado: 'processando', motivo: null, pronto: false,
        duracao: medidas?.duracao ?? null, largura: medidas?.largura ?? null, altura: medidas?.altura ?? null,
      };
      setVideo(novo);
      setProgresso(null);
      setEtapa('processando');
      onMudarRef.current({ videoId: novoId, ocupado: trocaEspera(novoId) });
    } catch (e: any) {
      emEnvio.current = null;
      if (novoId) descartarSeForDaqui(novoId);
      if (!vivo.current) return;
      if (!(e instanceof ErroEnvioVideo && e.tipo === 'cancelado')) {
        setErro(e instanceof ErroEnvioVideo && e.tipo === 'rede'
          ? `O envio parou (${e.message}). Confira a conexão e escolha o vídeo de novo.`
          : (e?.message || 'Não foi possível enviar o vídeo.'));
      }
      voltarPara(anterior);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enviar, lerMedidas]);

  const remover = () => {
    descartarSeForDaqui(video?.videoId);
    setErro(null);
    voltarPara(null);
  };

  /** Desiste da troca: o vídeo novo sai e o formulário volta ao salvo. */
  const voltarAoSalvo = () => {
    descartarSeForDaqui(video?.videoId);
    setErro(null);
    voltarPara(salvoValido);
  };
  const trocandoOSalvo = Boolean(salvoValido && video && video.videoId !== salvoValido.videoId);

  const pct = progresso && progresso.total > 0 ? Math.min(100, Math.round((progresso.enviados / progresso.total) * 100)) : 0;
  const mb = (b: number) => (b / MB).toFixed(b >= 10 * MB ? 0 : 1).replace('.', ',');
  const podeEscolher = etapa === 'vazio' || etapa === 'pronto' || etapa === 'processando';

  return (
    <div data-testid="anuncio-video-envio" className="space-y-2">
      <label className="text-[10px] font-black text-zinc-500 uppercase tracking-widest block">Vídeo do anúncio (opcional)</label>
      <p className="text-[10px] text-zinc-500 font-bold">
        Vertical 9:16, até {LIMITE_SEGUNDOS} segundos e até {LIMITE_MB} MB (MP4, MOV, WebM ou MKV). É convertido para H.264 em até 720x1280 e toca só no anúncio de tela cheia, que pode ser pulado. O banner do feed nunca toca vídeo: usa a imagem.
      </p>

      {etapa === 'conferindo' && <p role="status" className="text-xs font-bold text-zinc-400">Conferindo o vídeo...</p>}

      {etapa === 'enviando' && progresso && (
        <div className="space-y-1">
          <div className="h-2 rounded-full bg-white/5 overflow-hidden" role="progressbar" aria-label="Envio do vídeo" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
            <div className="h-full bg-rose-600 transition-all" style={{ width: `${pct}%` }} />
          </div>
          <p data-testid="anuncio-video-progresso" className="text-xs text-zinc-400">Enviando: {pct}% ({mb(progresso.enviados)} de {mb(progresso.total)} MB). Não feche esta janela.</p>
          <button type="button" onClick={() => abortar.current?.abort()} className="text-[11px] font-black uppercase tracking-widest text-zinc-400 hover:text-white">Cancelar envio</button>
        </div>
      )}

      {etapa === 'processando' && (
        <p role="status" data-testid="anuncio-video-processando" className="text-xs font-bold text-amber-400">
          {trocaEspera(video?.videoId)
            ? 'Vídeo enviado. O Bunny está convertendo. O anúncio segue com o vídeo atual; a troca pode ser salva quando a conversão terminar.'
            : 'Vídeo enviado. O Bunny está convertendo; pode salvar o anúncio: ele passa a tocar o vídeo quando a conversão terminar. Se o vídeo for recusado, o motivo aparece na lista de anúncios.'}
        </p>
      )}

      {etapa === 'pronto' && video && (
        <div className="flex gap-3 items-start">
          {video.video_url && (
            <div className="w-20 shrink-0 aspect-[9/16] rounded-lg overflow-hidden bg-black border border-white/10">
              <VideoAnuncioPlayer key={video.videoId} src={video.video_url} poster={video.capa_url || undefined} muted className="w-full h-full object-cover" onError={() => setPreviaFalhou(video.videoId)} />
            </div>
          )}
          <div className="space-y-1">
            <p role="status" data-testid="anuncio-video-pronto" className="text-xs font-bold text-emerald-400">
              Vídeo pronto{video.duracao ? `: ${emSegundos(video.duracao)} s` : ''}{video.largura && video.altura ? `, original ${video.largura}x${video.altura}` : ''}.
            </p>
            {previaFalhou === video.videoId && (
              <p data-testid="anuncio-video-previa-falhou" className="text-xs font-bold text-amber-400">
                A prévia não abriu neste navegador. No site, quando o vídeo não toca, o anúncio mostra a imagem.
              </p>
            )}
          </div>
        </div>
      )}

      {erro && <p role="alert" data-testid="anuncio-video-erro" className="text-xs font-bold text-rose-500">{erro}</p>}

      <div className="flex flex-wrap gap-2">
        {podeEscolher && (
          <label className="inline-block px-4 py-2 rounded-xl bg-white/5 text-[11px] font-black uppercase tracking-widest text-zinc-300 cursor-pointer hover:bg-white/10">
            {video ? 'Trocar vídeo' : 'Escolher vídeo'}
            <input
              data-testid="anuncio-video-input"
              type="file"
              accept={ACCEPT_DO_SELETOR}
              className="hidden"
              onChange={e => { const f = e.target.files?.[0] ?? null; e.target.value = ''; escolher(f); }}
            />
          </label>
        )}
        {trocandoOSalvo && (etapa === 'pronto' || etapa === 'processando') && (
          <button type="button" onClick={voltarAoSalvo} className="px-4 py-2 rounded-xl bg-white/5 text-[11px] font-black uppercase tracking-widest text-zinc-300 hover:bg-white/10">
            Voltar ao vídeo salvo
          </button>
        )}
        {video && (etapa === 'pronto' || etapa === 'processando') && (
          <button type="button" onClick={remover} className="px-4 py-2 rounded-xl bg-rose-600/10 text-[11px] font-black uppercase tracking-widest text-rose-500 hover:bg-rose-600 hover:text-white">
            Tirar o vídeo
          </button>
        )}
      </div>
    </div>
  );
};

export default VideoDoAnuncio;
