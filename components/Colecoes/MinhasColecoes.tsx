import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, Plus } from 'lucide-react';
import { api, ColecaoResumo } from '../../services/api';
import ImageWithFallback from '../ImageWithFallback';
import { useT } from '../../contexts/I18nContext';

/**
 * Minhas coleções (projeto 806283 da 99): a lista de quem está logado e o
 * formulário de criar (título, descrição e capa). Qualquer usuário cadastrado
 * cria quantas quiser (até 50). Tocar numa coleção abre a tela dela.
 */
interface Props {
  onClose: () => void;
  onAbrir: (id: string) => void;
}

const MinhasColecoes: React.FC<Props> = ({ onClose, onAbrir }) => {
  const t = useT();
  const [lista, setLista] = useState<ColecaoResumo[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [criando, setCriando] = useState(false);
  const [titulo, setTitulo] = useState('');
  const [descricao, setDescricao] = useState('');
  const [capa, setCapa] = useState<File | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const arquivoRef = useRef<HTMLInputElement>(null);

  const carregar = useCallback(async () => {
    try { setLista(await api.minhasColecoes()); }
    catch { setLista([]); setErro(t('colecoes.erro')); }
  }, [t]);
  useEffect(() => { carregar(); }, [carregar]);

  const criar = async () => {
    if (ocupado || !titulo.trim()) return;
    setOcupado(true);
    setErro(null);
    try {
      const nova = await api.criarColecao({ title: titulo, description: descricao, capa });
      onAbrir(nova._id);
    } catch (e: any) {
      setErro(e?.message || t('colecoes.erroSalvar'));
      setOcupado(false);
    }
  };

  return (
    <div className="h-full w-full bg-[var(--bg-color)] overflow-y-auto pb-40 scrollbar-hide">
      <header className="p-8 pt-16 md:p-12 flex items-start gap-4">
        <button onClick={onClose} aria-label={t('common.back')} className="p-3 rounded-full bg-white/5 border border-white/10 text-white/80"><ChevronLeft size={20} /></button>
        <h1 className="text-4xl font-black premium-text tracking-tighter">{t('colecoes.minhas')}</h1>
      </header>

      <div className="px-8 md:px-12 space-y-4">
        {erro && <p role="alert" className="text-xs font-bold text-rose-400">{erro}</p>}

        {!criando ? (
          <button onClick={() => setCriando(true)} className="w-full py-4 rounded-3xl bg-rose-600 text-white text-xs font-black uppercase tracking-widest flex items-center justify-center gap-2">
            <Plus size={16} /> {t('colecoes.nova')}
          </button>
        ) : (
          <section aria-label={t('colecoes.nova')} className="p-5 rounded-3xl bg-white/5 border border-white/10 space-y-4">
            <label className="block">
              <span className="text-[10px] font-black text-zinc-500 uppercase tracking-widest">{t('colecoes.campoTitulo')}</span>
              <input value={titulo} onChange={e => setTitulo(e.target.value)} maxLength={80} className="mt-1 w-full bg-black/30 border border-white/10 rounded-2xl px-4 py-3 text-sm text-[var(--text-color)] select-text" />
            </label>
            <label className="block">
              <span className="text-[10px] font-black text-zinc-500 uppercase tracking-widest">{t('colecoes.campoDescricao')}</span>
              <textarea value={descricao} onChange={e => setDescricao(e.target.value)} maxLength={500} rows={3} className="mt-1 w-full bg-black/30 border border-white/10 rounded-2xl px-4 py-3 text-sm text-[var(--text-color)] select-text" />
            </label>
            <div>
              <span className="text-[10px] font-black text-zinc-500 uppercase tracking-widest">{t('colecoes.campoCapa')}</span>
              <div className="flex items-center gap-3 mt-1">
                <button type="button" onClick={() => arquivoRef.current?.click()} className="px-4 py-2.5 rounded-xl bg-white/5 border border-white/10 text-xs font-black text-[var(--text-color)]">{t('colecoes.escolherCapa')}</button>
                <input ref={arquivoRef} type="file" accept="image/jpeg,image/png,image/webp" aria-label={t('colecoes.campoCapa')} className="hidden" onChange={e => setCapa(e.target.files?.[0] ?? null)} />
                {capa && <span className="text-xs text-zinc-400 truncate max-w-[12rem]">{capa.name}</span>}
              </div>
              <p className="mt-2 text-[11px] text-zinc-500">{t('colecoes.capaDica')}</p>
            </div>
            <div className="flex gap-3">
              <button onClick={criar} disabled={ocupado || !titulo.trim()} className="px-6 py-3 rounded-2xl bg-rose-600 text-white text-xs font-black uppercase tracking-widest disabled:opacity-50">{t('colecoes.criar')}</button>
              <button onClick={() => { setCriando(false); setErro(null); }} className="px-6 py-3 rounded-2xl bg-white/5 border border-white/10 text-[var(--text-color)] text-xs font-black uppercase tracking-widest">{t('colecoes.cancelar')}</button>
            </div>
          </section>
        )}

        {lista !== null && lista.length === 0 && !criando && !erro && (
          <p className="py-12 text-center text-zinc-600 font-bold uppercase tracking-widest text-xs">{t('colecoes.vazio')}</p>
        )}

        <ul className="space-y-3">
          {(lista || []).map(c => (
            <li key={c._id}>
              <button onClick={() => onAbrir(c._id)} className="w-full flex items-center gap-4 p-3 rounded-3xl bg-white/5 border border-white/5 text-left">
                <div className="w-28 aspect-[1200/630] shrink-0 rounded-2xl overflow-hidden bg-zinc-900">
                  {c.cover_image ? <ImageWithFallback src={c.cover_image} alt="" className="w-full h-full object-cover" /> : <div className="w-full h-full bg-gradient-to-br from-rose-900/40 to-zinc-900" />}
                </div>
                <div className="min-w-0">
                  <p className="font-black text-[var(--text-color)] leading-tight break-words">{c.title}</p>
                  <p className="mt-1 text-[11px] text-zinc-500 font-bold uppercase tracking-widest">{c.total} {t('colecoes.itens')}</p>
                </div>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
};

export default MinhasColecoes;
