import React, { useEffect, useRef, useState } from 'react';
import { X, Upload, Trash2 } from 'lucide-react';
import { api } from '../services/api';
import type { EdicaoResumo } from '../services/api';
import ImageWithFallback from './ImageWithFallback';

/**
 * Legendas e capas por idioma (Fase 7, frente B, itens 1 e 2). Janela usada
 * no Gerenciar Conteúdo (admin) e no Meu Estúdio (autor); o servidor decide
 * quem pode mexer (services/midiaPorIdiomaService.js) e a mensagem dele
 * aparece aqui. Painel interno: texto em português, como o resto do admin.
 *
 *  - alvo "episodio": legenda (.srt/.vtt) e capa do episódio por idioma;
 *    `semLegenda` esconde a legenda (episódio de quadrinho não tem vídeo).
 *  - alvo "obra": capa da obra por idioma.
 *
 * Fase 8, item 1 (`emEdicao`): obra ou capítulo de vídeo NO AR, aberto pelo
 * autor. O servidor guarda cada troca na edição pendente e devolve `edicao`;
 * aqui aparece o que está no ar e, ao lado, o que está pendente. "Remover"
 * marca a remoção; numa mudança pendente, o botão desfaz a mudança.
 */
export const IDIOMAS_MIDIA: { codigo: 'pt' | 'en' | 'es' | 'zh'; nome: string }[] = [
  { codigo: 'pt', nome: 'Português (PT-BR)' },
  { codigo: 'en', nome: 'English' },
  { codigo: 'es', nome: 'Español' },
  { codigo: 'zh', nome: '中文' },
];

interface Props {
  alvo: 'episodio' | 'obra';
  id: string;
  titulo: string;
  semLegenda?: boolean;
  subtitles?: { language: string; url: string }[];
  capas?: Partial<Record<string, string>>;
  onClose: () => void;
  /** Depois de cada envio ou remoção, com o que o servidor devolveu. */
  onChange?: (resposta: { subtitles?: any[]; thumbnailByLang?: any; coverByLang?: any }) => void;
  /** Item no ar aberto pelo autor: as trocas vão para a edição pendente. */
  emEdicao?: boolean;
  edicao?: EdicaoResumo | null;
  onEdicao?: (edicao: EdicaoResumo) => void;
}

type Pendentes = { capas: EdicaoResumo['mudancas']['capas']; legendas: EdicaoResumo['mudancas']['legendas'] };

const MidiaPorIdioma: React.FC<Props> = ({ alvo, id, titulo, semLegenda = false, subtitles = [], capas = {}, onClose, onChange, emEdicao = false, edicao = null, onEdicao }) => {
  const [legendas, setLegendas] = useState(subtitles);
  const [capasPorIdioma, setCapasPorIdioma] = useState<Partial<Record<string, string>>>(capas);
  const [pendentes, setPendentes] = useState<Pendentes>({ capas: edicao?.mudancas.capas ?? {}, legendas: edicao?.mudancas.legendas ?? {} });
  const [emAnalise, setEmAnalise] = useState(edicao?.status === 'enviada');
  // A edição mudou fora daqui (a lista recarregou): mostra a de agora.
  useEffect(() => {
    if (!emEdicao) return;
    setPendentes({ capas: edicao?.mudancas.capas ?? {}, legendas: edicao?.mudancas.legendas ?? {} });
    setEmAnalise(edicao?.status === 'enviada');
  }, [emEdicao, edicao]);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [mensagem, setMensagem] = useState<{ tipo: 'ok' | 'erro'; texto: string } | null>(null);
  const entrada = useRef<HTMLInputElement>(null);
  const alvoDoArquivo = useRef<{ tipo: 'legenda' | 'capa'; idioma: string } | null>(null);

  const tipoCapa = alvo === 'obra' ? 'capaObra' : 'capaEpisodio';

  const escolher = (tipo: 'legenda' | 'capa', idioma: string) => {
    alvoDoArquivo.current = { tipo, idioma };
    entrada.current!.accept = tipo === 'legenda' ? '.srt,.vtt,text/vtt' : 'image/jpeg,image/png';
    entrada.current!.value = '';
    entrada.current!.click();
  };

  const aplicar = (r: any) => {
    if (r.edicao) {
      setPendentes({ capas: r.edicao.mudancas.capas ?? {}, legendas: r.edicao.mudancas.legendas ?? {} });
      setEmAnalise(r.edicao.status === 'enviada');
      onEdicao?.(r.edicao);
      return;
    }
    if (r.subtitles) setLegendas(r.subtitles);
    if (r.thumbnailByLang) setCapasPorIdioma(r.thumbnailByLang);
    if (r.coverByLang) setCapasPorIdioma(r.coverByLang);
    onChange?.(r);
  };

  const aoEscolherArquivo = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const arquivo = e.target.files?.[0];
    const destino = alvoDoArquivo.current;
    if (!arquivo || !destino) return;
    const chave = `${destino.tipo}-${destino.idioma}`;
    setOcupado(chave);
    setMensagem(null);
    try {
      const r = await api.enviarMidiaIdioma(destino.tipo === 'legenda' ? 'legenda' : tipoCapa, id, destino.idioma, arquivo);
      aplicar(r);
      setMensagem({ tipo: 'ok', texto: r.edicao ? 'Guardado na edição. Envie para aprovação quando terminar.' : destino.tipo === 'legenda' ? 'Legenda salva.' : 'Capa salva.' });
    } catch (err: any) {
      setMensagem({ tipo: 'erro', texto: err?.message || 'Não foi possível enviar o arquivo.' });
    } finally {
      setOcupado(null);
    }
  };

  const remover = async (tipo: 'legenda' | 'capa', idioma: string) => {
    setOcupado(`${tipo}-${idioma}`);
    setMensagem(null);
    try {
      const r = await api.removerMidiaIdioma(tipo === 'legenda' ? 'legenda' : tipoCapa, id, idioma);
      aplicar(r);
      setMensagem({
        tipo: 'ok',
        texto: r.edicao
          ? (r.desfeito ? 'Mudança desfeita.' : 'Remoção guardada na edição. Envie para aprovação quando terminar.')
          : tipo === 'legenda' ? 'Legenda removida.' : 'Capa removida. Volta a valer a original.',
      });
    } catch (err: any) {
      setMensagem({ tipo: 'erro', texto: err?.message || 'Não foi possível remover.' });
    } finally {
      setOcupado(null);
    }
  };

  const botao = 'px-3 py-1.5 rounded-lg text-xs font-bold transition-all disabled:opacity-50';

  return (
    <div role="dialog" aria-label={alvo === 'obra' ? 'Capas por idioma' : 'Legendas e capas por idioma'} className="fixed inset-0 z-[3000] bg-black/80 backdrop-blur-xl flex items-center justify-center p-6">
      <div className="bg-[var(--card-bg)] rounded-[2.5rem] border border-[var(--border-color)] p-8 w-full max-w-xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-1">
          <h3 className="text-xl font-black tracking-tighter">{alvo === 'obra' ? 'Capas por idioma' : 'Legendas e capas por idioma'}</h3>
          <button onClick={onClose} aria-label="Fechar" className="text-zinc-500 hover:text-white transition-all"><X size={24} /></button>
        </div>
        <p className="text-xs text-zinc-600 font-bold mb-2 truncate">{titulo}</p>
        <p className="text-zinc-500 text-xs mb-5">
          {semLegenda ? '' : 'Legenda: arquivo .srt ou .vtt em UTF-8, um por idioma. '}
          Capa: JPEG ou PNG de até 5 MB. Sem a capa do idioma, aparece a original.
        </p>
        {emEdicao && (
          <p data-testid="midia-aviso-edicao" className="text-xs font-bold text-amber-400 mb-4">
            {emAnalise
              ? 'Edição em análise: aguarde a aprovação ou a devolução para mudar de novo.'
              : 'No ar: o que você mudar aqui fica guardado na edição e só vai ao ar depois da aprovação. Até lá continua valendo o que está no ar.'}
          </p>
        )}

        {mensagem && (
          <div role="status" className={`mb-4 text-xs font-bold rounded-xl px-4 py-2 ${mensagem.tipo === 'ok' ? 'bg-emerald-600/15 text-emerald-400' : 'bg-rose-600/15 text-rose-400'}`}>{mensagem.texto}</div>
        )}

        <div className="space-y-4">
          {IDIOMAS_MIDIA.map(({ codigo, nome }) => {
            const legenda = legendas.find(l => l.language === codigo);
            const capa = capasPorIdioma[codigo];
            // Fase 8: mudança pendente deste idioma (só com `emEdicao`).
            const legPendente = emEdicao ? pendentes.legendas[codigo] : undefined;
            const capaPendente = emEdicao ? pendentes.capas[codigo] : undefined;
            const travado = ocupado !== null || emAnalise;
            const desfazer = 'px-3 py-1.5 rounded-lg text-xs font-bold transition-all disabled:opacity-50 bg-white/10 text-zinc-300 hover:bg-white/20';
            return (
              <div key={codigo} data-testid={`midia-${codigo}`} className="rounded-2xl border border-white/10 p-4">
                <div className="text-sm font-black mb-3">{nome}</div>
                {/* A linha quebra quando não cabe (celular): os botões descem juntos,
                    à direita, em vez de saírem do quadro (Desfazer cortado em 360 px). */}
                {!semLegenda && (
                  <div data-testid={`midia-linha-legenda-${codigo}`} className="flex flex-wrap items-center gap-2 mb-3">
                    <span className="text-[11px] text-zinc-500 w-16 shrink-0">Legenda</span>
                    {legPendente ? (
                      <span data-testid={`midia-pendente-legenda-${codigo}`} className="text-xs flex-1 text-amber-400">
                        {legPendente.remover ? 'Remoção aguardando aprovação' : 'Nova, aguardando aprovação'}
                      </span>
                    ) : (
                      <span className={`text-xs flex-1 ${legenda ? 'text-emerald-400' : 'text-zinc-600'}`}>{legenda ? 'Enviada' : 'Sem legenda'}</span>
                    )}
                    <div className="flex gap-2 ml-auto">
                    <button disabled={travado} onClick={() => escolher('legenda', codigo)} className={`${botao} bg-violet-600 text-white hover:bg-violet-500`} aria-label={`${legenda || legPendente?.url ? 'Trocar' : 'Enviar'} legenda ${nome}`}>
                      <Upload size={12} className="inline mr-1" />{ocupado === `legenda-${codigo}` ? 'Enviando...' : legenda || legPendente?.url ? 'Trocar' : 'Enviar'}
                    </button>
                    {legPendente ? (
                      <button disabled={travado} onClick={() => remover('legenda', codigo)} className={desfazer} aria-label={`Desfazer legenda ${nome}`}>Desfazer</button>
                    ) : legenda && (
                      <button disabled={travado} onClick={() => remover('legenda', codigo)} className={`${botao} bg-rose-600/15 text-rose-400 hover:bg-rose-600 hover:text-white`} aria-label={`Remover legenda ${nome}`}><Trash2 size={12} /></button>
                    )}
                    </div>
                  </div>
                )}
                <div data-testid={`midia-linha-capa-${codigo}`} className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] text-zinc-500 w-16 shrink-0">Capa</span>
                  {capa
                    ? <div className="w-9 h-14 rounded-md overflow-hidden bg-zinc-900 shrink-0"><ImageWithFallback src={capa} className="w-full h-full object-cover" alt={`Capa ${nome}`} /></div>
                    : null}
                  {capaPendente
                    ? <div className="w-9 h-14 rounded-md overflow-hidden bg-zinc-900 shrink-0 ring-2 ring-amber-400"><ImageWithFallback src={capaPendente} className="w-full h-full object-cover" alt={`Capa nova ${nome}`} /></div>
                    : null}
                  {capaPendente !== undefined ? (
                    <span data-testid={`midia-pendente-capa-${codigo}`} className="text-xs flex-1 text-amber-400">
                      {capaPendente ? 'Nova, aguardando aprovação' : 'Remoção aguardando aprovação'}
                    </span>
                  ) : (
                    <span className={`text-xs flex-1 ${capa ? 'text-emerald-400' : 'text-zinc-600'}`}>{capa ? 'Enviada' : 'Usa a original'}</span>
                  )}
                  <div className="flex gap-2 ml-auto">
                  <button disabled={travado} onClick={() => escolher('capa', codigo)} className={`${botao} bg-violet-600 text-white hover:bg-violet-500`} aria-label={`${capa || capaPendente ? 'Trocar' : 'Enviar'} capa ${nome}`}>
                    <Upload size={12} className="inline mr-1" />{ocupado === `capa-${codigo}` ? 'Enviando...' : capa || capaPendente ? 'Trocar' : 'Enviar'}
                  </button>
                  {capaPendente !== undefined ? (
                    <button disabled={travado} onClick={() => remover('capa', codigo)} className={desfazer} aria-label={`Desfazer capa ${nome}`}>Desfazer</button>
                  ) : capa && (
                    <button disabled={travado} onClick={() => remover('capa', codigo)} className={`${botao} bg-rose-600/15 text-rose-400 hover:bg-rose-600 hover:text-white`} aria-label={`Remover capa ${nome}`}><Trash2 size={12} /></button>
                  )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
        <input ref={entrada} type="file" className="hidden" data-testid="midia-arquivo" onChange={aoEscolherArquivo} />
      </div>
    </div>
  );
};

export default MidiaPorIdioma;
