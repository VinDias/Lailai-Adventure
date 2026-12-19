import React, { useEffect, useState } from 'react';
import { ChevronLeft, Plus, Check, X } from 'lucide-react';
import { api } from '../../services/api';
import ImageWithFallback from '../ImageWithFallback';
import { useT } from '../../contexts/I18nContext';

/**
 * Busca para montar a coleção (projeto 806283): o dono procura uma obra pelo
 * nome, e adiciona a obra inteira ou abre a lista de capítulos dela e escolhe
 * um. Capítulos de obras diferentes entram na mesma coleção (estilo playlist).
 * A busca é a mesma da lupa do app (já respeita classificação e controle dos pais).
 */
interface Props {
  colecaoId: string;
  onAdicionado: () => void | Promise<void>;
  onClose: () => void;
}

const chaveDe = (tipo: string, id: string) => `${tipo}:${id}`;

const SeletorDeItens: React.FC<Props> = ({ colecaoId, onAdicionado, onClose }) => {
  const t = useT();
  const [consulta, setConsulta] = useState('');
  const [obras, setObras] = useState<any[]>([]);
  const [capitulosBusca, setCapitulosBusca] = useState<any[]>([]);
  const [obraAberta, setObraAberta] = useState<any | null>(null);
  const [capitulos, setCapitulos] = useState<any[]>([]);
  const [feitos, setFeitos] = useState<Set<string>>(new Set());
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    const q = consulta.trim();
    if (q.length < 2) { setObras([]); setCapitulosBusca([]); return; }
    const espera = setTimeout(async () => {
      const r = await api.searchContent(q);
      setObras(r.series || []);
      setCapitulosBusca(r.episodes || []);
    }, 250);
    return () => clearTimeout(espera);
  }, [consulta]);

  useEffect(() => {
    if (!obraAberta) { setCapitulos([]); return; }
    let vivo = true;
    api.getEpisodesBySeries(obraAberta._id).then(lista => { if (vivo) setCapitulos((lista || []).filter((c: any) => !c.status || c.status === 'published')); }).catch(() => { if (vivo) setCapitulos([]); });
    return () => { vivo = false; };
  }, [obraAberta]);

  const adicionar = async (tipo: 'obra' | 'capitulo', seriesId: string, episodeId?: string) => {
    const chave = chaveDe(tipo, episodeId || seriesId);
    if (ocupado || feitos.has(chave)) return;
    setOcupado(chave);
    setErro(null);
    try {
      await api.adicionarItemNaColecao(colecaoId, { tipo, seriesId, ...(episodeId ? { episodeId } : {}) });
      setFeitos(prev => new Set(prev).add(chave));
      await onAdicionado();
    } catch (e: any) {
      // 409: já estava na coleção (ou chegou ao limite); mostra o motivo do servidor.
      if (e?.status === 409 && /já está/.test(e.message || '')) setFeitos(prev => new Set(prev).add(chave));
      else setErro(e?.message || t('colecoes.erroSalvar'));
    } finally { setOcupado(null); }
  };

  const BotaoAdicionar: React.FC<{ chave: string; onClick: () => void; rotulo: string }> = ({ chave, onClick, rotulo }) => {
    const feito = feitos.has(chave);
    return (
      <button onClick={onClick} disabled={feito || ocupado === chave} aria-label={rotulo}
        className={`shrink-0 px-4 py-2 rounded-xl text-[11px] font-black uppercase tracking-widest flex items-center gap-1.5 ${feito ? 'bg-emerald-600/20 text-emerald-400' : 'bg-rose-600 text-white'} disabled:opacity-70`}>
        {feito ? <><Check size={13} /> {t('colecoes.adicionado')}</> : <><Plus size={13} /> {rotulo}</>}
      </button>
    );
  };

  return (
    <div role="dialog" aria-label={t('colecoes.adicionar')} className="fixed inset-0 z-[1700] bg-[var(--bg-color)] flex flex-col">
      <div className="p-4 flex items-center gap-3 border-b border-white/10" style={{ paddingTop: 'max(env(safe-area-inset-top, 0px), 16px)' }}>
        {obraAberta
          ? <button onClick={() => setObraAberta(null)} aria-label={t('common.back')} className="p-2 rounded-full bg-white/5 text-white/80"><ChevronLeft size={18} /></button>
          : <span className="w-9" />}
        {obraAberta
          ? <p className="flex-1 font-black text-[var(--text-color)] truncate">{obraAberta.title}</p>
          : <input autoFocus value={consulta} onChange={e => setConsulta(e.target.value)} placeholder={t('colecoes.buscar')} aria-label={t('colecoes.buscar')}
              className="flex-1 bg-white/5 border border-white/10 rounded-2xl px-4 py-3 text-sm text-[var(--text-color)] select-text" />}
        <button onClick={onClose} aria-label={t('common.close')} className="p-2 rounded-full bg-white/5 text-white/80"><X size={18} /></button>
      </div>

      {erro && <p role="alert" className="px-4 pt-3 text-xs font-bold text-rose-400">{erro}</p>}

      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {!obraAberta && obras.map(o => (
          <div key={o._id} className="flex items-center gap-3 p-3 rounded-3xl bg-white/5 border border-white/5">
            <div className="w-12 h-16 shrink-0 rounded-xl overflow-hidden bg-black"><ImageWithFallback src={o.cover_image} alt="" className="w-full h-full object-cover" /></div>
            <div className="flex-1 min-w-0">
              <p className="font-black text-[var(--text-color)] leading-tight break-words">{o.title}</p>
              <button onClick={() => setObraAberta(o)} className="mt-1 text-[11px] font-black text-zinc-400 uppercase tracking-widest underline">{t('colecoes.verCapitulos')}</button>
            </div>
            <BotaoAdicionar chave={chaveDe('obra', o._id)} rotulo={t('colecoes.obraInteira')} onClick={() => adicionar('obra', o._id)} />
          </div>
        ))}

        {!obraAberta && capitulosBusca.map(c => (
          <div key={c._id} className="flex items-center gap-3 p-3 rounded-3xl bg-white/5 border border-white/5">
            <div className="flex-1 min-w-0">
              <p className="font-black text-[var(--text-color)] leading-tight break-words">{c.title}</p>
              <p className="mt-1 text-[11px] text-zinc-500 font-bold uppercase tracking-widest break-words">{c.seriesTitle}{c.episode_number != null ? ` · ${t('colecoes.capitulo')} ${c.episode_number}` : ''}</p>
            </div>
            {c.seriesId && <BotaoAdicionar chave={chaveDe('capitulo', c._id)} rotulo={t('colecoes.capitulo')} onClick={() => adicionar('capitulo', String(c.seriesId), c._id)} />}
          </div>
        ))}

        {obraAberta && capitulos.map(c => (
          <div key={c._id} className="flex items-center gap-3 p-3 rounded-3xl bg-white/5 border border-white/5">
            <p className="flex-1 min-w-0 font-black text-[var(--text-color)] leading-tight break-words">{c.episode_number != null ? `${c.episode_number}. ` : ''}{c.title}</p>
            <BotaoAdicionar chave={chaveDe('capitulo', c._id)} rotulo={t('colecoes.adicionar1')} onClick={() => adicionar('capitulo', obraAberta._id, c._id)} />
          </div>
        ))}
      </div>
    </div>
  );
};

export default SeletorDeItens;
