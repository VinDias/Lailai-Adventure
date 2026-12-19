
import React, { useState, useEffect } from 'react';
import { Series, User, Episode } from '../types';
import { api } from '../services/api';
import { Check, ThumbsUp, Calendar } from 'lucide-react';
import Ads from './Ads';
import ImageWithFallback from './ImageWithFallback';
import ContinueCarousel from './ContinueCarousel';
import ProgressBar from './ProgressBar';
import { useSettings } from '../contexts/SettingsContext';
import { isPremiumActive } from '../utils/premium';
import { useT, useI18n } from '../contexts/I18nContext';
import { capaDaObra, capaDoEpisodio } from '../utils/capaPorIdioma';
import SeloOriginal from './SeloOriginal';
import { localizeSeries } from '../i18n/localizeContent';
import SuperReaderButton from './SuperReaderButton';
import SinalizarButton from './SinalizarButton';
import CanalPublico from './CanalPublico';
import { useCamadaVoltar } from '../utils/pilhaVoltar';

interface HiQuaProps {
  user: User | null;
  onOpen: (ep: Episode, s: Series, episodes: any[]) => void;
  focusSeriesId?: string | null;
  // Projeto 805968: anúncio que abre um capítulo. Com ele, a obra abre direto no capítulo.
  focusEpisodeId?: string | null;
  onFocusConsumed?: () => void;
  // A obra pedida não abre para este leitor (fora do ar, filtro parental):
  // quem chamou leva ao catálogo, em vez de nada acontecer.
  onObraIndisponivel?: () => void;
  onOpenAgenda?: () => void;
  // Abre uma obra em OUTRA tela (usado pela CanalPublico — ver HQCine.tsx
  // para o comentário completo). Opcional para não quebrar quem já
  // renderiza HiQua sem essa prop.
  onOpenSeriesElsewhere?: (seriesId: string, contentType?: string) => void;
}

const HiQua: React.FC<HiQuaProps> = ({ user, onOpen, focusSeriesId, focusEpisodeId, onObraIndisponivel, onFocusConsumed, onOpenAgenda, onOpenSeriesElsewhere }) => {
  const t = useT();
  const { lang } = useI18n();
  const { ad_frequency_feed } = useSettings();
  const [series, setSeries] = useState<Series[]>([]);
  const [filter, setFilter] = useState('');
  const [selectedSeries, setSelectedSeries] = useState<Series | null>(null);
  const [content, setContent] = useState<{seasons: any[], episodes: Episode[]} | null>(null);
  const [loading, setLoading] = useState(true);
  const [isFavorited, setIsFavorited] = useState(false);
  const [favBusy, setFavBusy] = useState(false);
  const [likeBusy, setLikeBusy] = useState(false);
  const [myVote, setMyVote] = useState<'like' | 'dislike' | null>(null);
  const [likes, setLikes] = useState(0);
  // Canal da série aberta (Fase 5 Bloco 1, Task 10) — ver HQCine.tsx.
  const [channelInfo, setChannelInfo] = useState<{ id: string; name: string } | null>(null);
  const [viewingChannel, setViewingChannel] = useState<{ id: string; name: string } | null>(null);
  // Guarda a série aberta para descartar respostas atrasadas de uma série anterior
  const openSeriesIdRef = React.useRef<string | null>(null);
  // Lista do carrossel "Continuar", buscada aqui e reaproveitada nos cards do
  // catálogo (barra de progresso) — evita uma segunda requisição idêntica.
  const [continueItems, setContinueItems] = useState<any[]>([]);

  // Ordem da grade vem do algoritmo de recomendação (Fase 4 Bloco 4); erro OU
  // lista vazia caem no fallback getSeries() com o filtro manual de hoje —
  // a recomendação nunca pode derrubar o feed (spec: seção "Feeds").
  useEffect(() => {
    const carregar = async () => {
      try {
        const recomendadas = await api.getRecommendations('hiqua');
        if (Array.isArray(recomendadas) && recomendadas.length > 0) {
          setSeries(recomendadas);
          return;
        }
      } catch {
        // cai no fallback abaixo
      }
      try {
        const todas = await api.getSeries();
        setSeries(todas.filter(s => s.content_type === 'hiqua'));
      } catch {
        // mantém a lista vazia, como o comportamento anterior
      }
    };
    carregar().finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    api.getContinueList('hiqua').then(setContinueItems).catch(() => {});
  }, []);

  const progressoPorObra = React.useMemo(
    () => new Map(continueItems.map((i: any) => [String(i.seriesId), i.percent])),
    [continueItems],
  );

  const handleOpenSeries = async (s: Series) => {
    const sid = String(s._id);
    openSeriesIdRef.current = sid;
    setSelectedSeries(s);
    setContent(null);
    setIsFavorited(false);
    setMyVote(null);
    setLikes(0);
    setChannelInfo(null);
    try {
      const data = await api.getSeriesContent(s._id);
      if (openSeriesIdRef.current === sid) setContent(data);
    } catch (e) {
      console.error("Error loading series content", e);
    }
    // Nome do canal (Task 10) — só busca quando a série tem channelId.
    if (s.channelId) {
      api.getChannel(String(s.channelId)).then(c => {
        if (openSeriesIdRef.current !== sid) return;
        setChannelInfo({ id: String(c._id), name: c.name });
      }).catch(() => {});
    }
    // Carrega estado de favorito e curtidas da série (descarta respostas atrasadas)
    if (user) {
      api.getFavorites().then(favs => {
        if (openSeriesIdRef.current !== sid) return;
        setIsFavorited(favs.some(f => String(f.seriesId) === sid));
      }).catch(() => {});
    }
    api.getSeriesVote(s._id).then(v => {
      if (openSeriesIdRef.current !== sid) return;
      setMyVote(v.myVote);
      setLikes(v.likes);
    }).catch(() => {});
  };

  // Abre direto no episódio indicado pelo carrossel "Continuar" — pula a
  // tela de seleção da série e vai direto ao leitor, como um clique no episódio.
  // Busca a série direto na API (não usa o array `series` já carregado pela
  // aba): esse array pode ainda não ter chegado quando o usuário clica, e
  // procurar nele fazia o clique não fazer nada em silêncio. Se a série ou o
  // episódio não forem encontrados, lança — o carrossel mostra o erro em vez
  // de esconder a falha.
  const handleContinuar = async (seriesId: string, episodeId: string) => {
    const s = await api.getSeriesById(seriesId);
    const data = await api.getSeriesContent(s._id);
    const ep = data.episodes.find((e: any) => String(e._id || e.id) === episodeId);
    if (!ep) throw new Error(`Episódio ${episodeId} não encontrado na série ${seriesId}`);
    onOpen(ep, s, data.episodes);
  };

  const toggleFavorite = async () => {
    if (!selectedSeries || !user || favBusy) return;
    setFavBusy(true);
    try {
      if (isFavorited) {
        await api.removeFavorite(selectedSeries._id);
        setIsFavorited(false);
      } else {
        await api.addFavorite(selectedSeries._id);
        setIsFavorited(true);
      }
    } catch (e) {
      // mantém o estado anterior em caso de erro
    } finally {
      setFavBusy(false);
    }
  };

  const toggleLike = async () => {
    if (!selectedSeries || !user || likeBusy) return;
    setLikeBusy(true);
    const liked = myVote === 'like';
    // Atualização otimista do contador
    setMyVote(liked ? null : 'like');
    setLikes(l => Math.max(0, l + (liked ? -1 : 1)));
    try {
      if (liked) await api.removeSeriesVote(selectedSeries._id);
      else await api.voteSeries(selectedSeries._id, 'like');
    } catch (e) {
      // Reverte a atualização otimista em caso de erro
      setMyVote(liked ? 'like' : null);
      setLikes(l => Math.max(0, l + (liked ? 1 : -1)));
    } finally {
      setLikeBusy(false);
    }
  };

  // Obra pedida que não está na lista desta aba (a recomendação traz só uma
  // parte do catálogo): busca na API. Obra de outra aba vai para a aba dela;
  // obra fora do ar fica no catálogo (página segura, projeto 805968).
  const abrirObraPeloId = (seriesId: string) => {
    api.getSeriesById(seriesId).then((s: any) => {
      if (!s) { onObraIndisponivel?.(); return; }
      if (s.content_type && s.content_type !== 'hiqua' && onOpenSeriesElsewhere) onOpenSeriesElsewhere(seriesId, s.content_type);
      else handleOpenSeries(s);
    }).catch(() => onObraIndisponivel?.());
  };

  useEffect(() => {
    if (!focusSeriesId || series.length === 0) return;
    const seriesId = focusSeriesId;
    // Projeto 805968: anúncio com capítulo abre o capítulo; capítulo que
    // não abre (saiu do ar entre a lista e o clique) cai na obra.
    if (focusEpisodeId) {
      onFocusConsumed?.();
      handleContinuar(seriesId, focusEpisodeId).catch(() => abrirObraPeloId(seriesId));
      return;
    }
    const target = series.find(s => s._id === seriesId);
    onFocusConsumed?.();
    if (target) handleOpenSeries(target);
    else abrirObraPeloId(seriesId);
  }, [focusSeriesId, focusEpisodeId, series]);

  // Botão voltar do Android: modal de detalhe da série conta como uma camada.
  useCamadaVoltar(!!selectedSeries, () => setSelectedSeries(null));
  // CanalPublico — camada à parte, empilhada sobre o modal de detalhe.
  useCamadaVoltar(!!viewingChannel, () => setViewingChannel(null));

  if (loading) return <div className="h-full w-full flex items-center justify-center bg-[var(--bg-color)]"><div className="w-10 h-10 border-4 border-rose-500/20 border-t-rose-500 rounded-full animate-spin" /></div>;

  return (
    <div className="h-full w-full bg-[var(--bg-color)] overflow-y-auto pb-40 scrollbar-hide">
      <header className="p-8 pt-16 md:p-12 flex items-start justify-between gap-4">
        <div>
          <h1 className="text-4xl font-black premium-text tracking-tighter mb-2">HI-QUA</h1>
          <p className="text-zinc-500 text-[10px] font-black uppercase tracking-[0.3em] ml-1">{t('feed.hiquaTagline')}</p>
        </div>
        <button
          onClick={onOpenAgenda}
          aria-label={t('agenda.open')}
          className="p-3 rounded-full bg-white/5 border border-white/10 text-zinc-400 hover:text-[var(--text-color)] hover:bg-white/10 transition-all shrink-0"
        >
          <Calendar size={20} />
        </button>
      </header>

      <div className="px-8 mb-6">
        <input
          type="text"
          placeholder={t('feed.searchPlaceholder')}
          className="w-full bg-white/5 border border-white/10 p-4 rounded-2xl text-white text-sm focus:border-rose-500/50 transition-all outline-none"
          value={filter}
          onChange={e => setFilter(e.target.value)}
        />
      </div>

      <ContinueCarousel contentType="hiqua" items={continueItems} onOpen={handleContinuar} />

      <section className="px-8">
        {!isPremiumActive(user) && <Ads />}
        {series.length === 0 ? (
          <div className="py-20 text-center">
            <p className="text-zinc-600 font-bold uppercase tracking-widest text-xs">{t('feed.noWebtoons')}</p>
          </div>
        ) : (
          <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5 gap-6">
            {series.filter(s => s.title.toLowerCase().includes(filter.toLowerCase()) || s.genre.toLowerCase().includes(filter.toLowerCase())).map((s, idx) => {
              const progresso = progressoPorObra.get(String(s._id));
              return (
              <React.Fragment key={s._id}>
                <div onClick={() => handleOpenSeries(s)} className="group cursor-pointer">
                  <div className="aspect-[9/16] bg-black rounded-[2.5rem] overflow-hidden relative ring-1 ring-white/5 transition-all group-hover:scale-[0.98] group-hover:ring-rose-500/50">
                    <ImageWithFallback src={capaDaObra(s, lang)} className="w-full h-full object-cover opacity-80 group-hover:opacity-100 transition-all duration-700" alt={s.title} />
                    {s.isOriginal && <SeloOriginal className="absolute top-5 left-5" />}
                    <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-transparent to-transparent" />
                    <div className="absolute bottom-6 left-6 right-6">
                       <h3 className="text-lg font-black text-white leading-tight">{s.title}</h3>
                       {progresso !== undefined && (
                         <div className="mt-2"><ProgressBar percent={progresso} /></div>
                       )}
                    </div>
                  </div>
                </div>
                {/* Intercalar anúncios a cada 4 itens no feed se não for premium */}
                {!isPremiumActive(user) && (idx + 1) % ad_frequency_feed === 0 && <div className="col-span-2 md:col-span-4 lg:col-span-5"><Ads /></div>}
              </React.Fragment>
              );
            })}
          </div>
        )}
      </section>

      {selectedSeries && content && (
        <div className="fixed inset-0 bg-black/95 backdrop-blur-3xl z-[1500] animate-apple p-8 overflow-y-auto">
           <button onClick={() => setSelectedSeries(null)} className="absolute top-8 right-8 text-white/40 hover:text-white transition-all"><svg className="w-10 h-10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6L6 18M6 6l12 12"/></svg></button>
           <div className="max-w-4xl mx-auto pt-20">
              <div className="flex flex-col md:flex-row gap-12 mb-16">
                 <ImageWithFallback src={capaDaObra(selectedSeries, lang)} className="w-64 aspect-[9/16] rounded-[2.5rem] object-cover shadow-2xl" alt={selectedSeries.title} />
                 <div className="flex-1">
                    <h2 className="text-6xl font-black text-white mb-6 tracking-tighter italic">{selectedSeries.title}</h2>
                    {selectedSeries.isOriginal && <div className="mb-4"><SeloOriginal /></div>}
                    {channelInfo && (
                      <button
                        type="button"
                        onClick={() => setViewingChannel(channelInfo)}
                        className="text-zinc-500 hover:text-rose-400 text-xs font-black uppercase tracking-widest mb-4 transition-colors block"
                      >
                        {t('portal.channelLabel')}: {channelInfo.name}
                      </button>
                    )}
                    <p className="text-zinc-400 text-lg leading-relaxed mb-8">{localizeSeries(selectedSeries, lang).description}</p>
                    <div className="flex flex-wrap items-center gap-4">
                      <button
                        onClick={toggleFavorite}
                        disabled={favBusy || !user}
                        className={`px-12 py-5 font-black rounded-2xl transition-all disabled:opacity-50 flex items-center gap-3 ${isFavorited ? 'bg-emerald-500 text-black hover:bg-emerald-400' : 'bg-white text-black hover:bg-zinc-200'}`}
                      >
                        {isFavorited && <Check size={18} strokeWidth={3} />}
                        {isFavorited ? t('feed.inMyList') : t('feed.addToList')}
                      </button>
                      <button
                        onClick={toggleLike}
                        disabled={!user || likeBusy}
                        aria-label="Curtir série"
                        className={`px-5 py-5 rounded-2xl border transition-all flex items-center gap-2 disabled:opacity-50 ${myVote === 'like' ? 'bg-rose-600 border-rose-500 text-white' : 'bg-white/5 border-white/10 text-white/50 hover:text-white'}`}
                      >
                        <ThumbsUp size={18} fill={myVote === 'like' ? 'currentColor' : 'none'} />
                        <span className="font-black text-sm">{likes}</span>
                      </button>
                      <SuperReaderButton user={user} seriesId={selectedSeries._id} />
                      <SinalizarButton user={user} seriesId={selectedSeries._id} />
                    </div>
                 </div>
              </div>
              <div className="space-y-4">
                 <h3 className="text-xl font-black text-white mb-6">{t('feed.episodes')}</h3>
                 {content.episodes.map(ep => (
                   <div key={ep._id || ep.id} onClick={() => onOpen(ep, selectedSeries, content.episodes)} className="p-6 bg-white/5 border border-white/5 rounded-3xl flex items-center gap-6 cursor-pointer hover:bg-white/10 transition-all">
                      <div className="w-20 h-28 bg-black rounded-2xl overflow-hidden shrink-0">
                         <ImageWithFallback src={capaDoEpisodio(ep, lang) || (ep as any).panels?.[0]?.image_url || capaDaObra(selectedSeries, lang)} className="w-full h-full object-cover opacity-60" alt={ep.title} />
                      </div>
                      <div className="flex-1">
                         <div className="flex items-center gap-2">
                            <span className="text-rose-500 font-black text-[10px] uppercase tracking-widest">{t('feed.chapter')} {ep.episode_number}</span>
                            {ep.isPremium && <span className="bg-amber-500 text-black text-[9px] font-black px-2.5 py-0.5 rounded-full">{t('common.premium')}</span>}
                         </div>
                         <h4 className="text-white font-bold text-lg">{ep.title}</h4>
                         {ep.description && (
                           <p data-testid="episode-description" className="text-zinc-500 text-xs font-medium mt-1 line-clamp-2 max-w-md">{ep.description}</p>
                         )}
                      </div>
                   </div>
                 ))}
              </div>
           </div>
        </div>
      )}

      {viewingChannel && (
        <CanalPublico
          channelId={viewingChannel.id}
          user={user}
          onClose={() => setViewingChannel(null)}
          onOpenSeries={onOpenSeriesElsewhere ?? (() => {})}
        />
      )}
    </div>
  );
};

export default HiQua;
