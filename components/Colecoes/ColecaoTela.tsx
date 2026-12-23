import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronLeft, Lock, Pencil, Plus, Share2, Trash2, X } from 'lucide-react';
import { api, ColecaoCompleta, ItemDaColecao } from '../../services/api';
import { User } from '../../types';
import ImageWithFallback from '../ImageWithFallback';
import SeletorDeItens from './SeletorDeItens';
import { useT } from '../../contexts/I18nContext';
import { NOME_BOTAO } from '../../utils/contentTypeLabels';
import { linkDaColecao } from '../../utils/colecaoLink';

/**
 * Tela da coleção (projeto 806283 da 99): capa, título, criador e a lista de
 * itens, estilo playlist. É pública (o visitante abre pelo link), e o DONO vê
 * por cima os controles de editar, reordenar, tirar item, trocar a capa e apagar.
 *
 * A tela só lista: tocar num item chama `onAbrirItem`, e quem abre é o fluxo
 * normal da obra (App.tsx), onde Premium, Bilhete, classificação etária e
 * controle dos pais continuam valendo. A coleção nunca abre conteúdo por conta própria.
 */
export type ItemAbrivel = Extract<ItemDaColecao, { obra: unknown }>;

interface Props {
  colecaoId: string;
  user: User | null;
  onClose: () => void;
  onAbrirItem: (item: ItemAbrivel) => void;
  /** Visitante: leva à tela de entrar ou criar conta. */
  onEntrar?: () => void;
  /** A coleção foi apagada pelo dono. */
  onApagada?: () => void;
}

const ehAbrivel = (i: ItemDaColecao): i is ItemAbrivel => !i.indisponivel;

const ColecaoTela: React.FC<Props> = ({ colecaoId, user, onClose, onAbrirItem, onEntrar, onApagada }) => {
  const t = useT();
  const [dados, setDados] = useState<ColecaoCompleta | null>(null);
  const [estado, setEstado] = useState<'carregando' | 'ok' | 'naoEncontrada' | 'erro'>('carregando');
  const [editando, setEditando] = useState(false);
  const [adicionando, setAdicionando] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);
  const [titulo, setTitulo] = useState('');
  const [descricao, setDescricao] = useState('');
  const [capa, setCapa] = useState<File | null>(null);
  const arquivoRef = useRef<HTMLInputElement>(null);

  const carregar = useCallback(async () => {
    try {
      const c = await api.getColecao(colecaoId);
      setDados(c);
      setEstado('ok');
    } catch (e: any) {
      setEstado(e?.status === 404 ? 'naoEncontrada' : 'erro');
    }
  }, [colecaoId]);

  useEffect(() => { setEstado('carregando'); carregar(); }, [carregar]);

  if (estado === 'carregando') {
    return <div className="h-full w-full flex items-center justify-center bg-[var(--bg-color)]"><div className="w-10 h-10 border-4 border-rose-500/20 border-t-rose-500 rounded-full animate-spin" /></div>;
  }

  const voltar = (
    <button onClick={onClose} aria-label={t('common.back')} className="p-3 rounded-full bg-black/50 backdrop-blur-md border border-white/10 text-white/80 hover:text-white">
      <ChevronLeft size={20} />
    </button>
  );

  if (estado !== 'ok' || !dados) {
    return (
      <div className="h-full w-full bg-[var(--bg-color)] p-8 pt-16">
        {voltar}
        <p className="mt-10 text-center text-zinc-500 font-bold uppercase tracking-widest text-xs">
          {estado === 'naoEncontrada' ? t('colecoes.naoEncontrada') : t('colecoes.erro')}
        </p>
      </div>
    );
  }

  const ehDono = dados.ehDono;
  const avisar = (texto: string) => { setAviso(texto); setTimeout(() => setAviso(null), 2500); };

  const compartilhar = async () => {
    const url = linkDaColecao(dados._id, window.location, dados.versao);
    try {
      if (typeof navigator.share === 'function') {
        await navigator.share({ title: dados.title, url });
        return;
      }
    } catch (e: any) {
      if (e?.name === 'AbortError') return;
    }
    try {
      await navigator.clipboard.writeText(url);
      avisar(t('colecoes.linkCopiado'));
    } catch {
      window.prompt(t('colecoes.compartilhar'), url);
    }
  };

  const abrirEdicao = () => { setTitulo(dados.title); setDescricao(dados.description); setCapa(null); setEditando(true); };

  const salvar = async () => {
    if (ocupado || !titulo.trim()) return;
    setOcupado(true);
    try {
      await api.atualizarColecao(dados._id, { title: titulo, description: descricao, capa });
      setEditando(false);
      await carregar();
    } catch (e: any) {
      avisar(e?.message || t('colecoes.erroSalvar'));
    } finally { setOcupado(false); }
  };

  const tirarCapa = async () => {
    if (ocupado) return;
    setOcupado(true);
    try { await api.tirarCapaDaColecao(dados._id); await carregar(); }
    catch (e: any) { avisar(e?.message || t('colecoes.erroSalvar')); }
    finally { setOcupado(false); }
  };

  const apagar = async () => {
    if (ocupado || !window.confirm(t('colecoes.excluirConfirma'))) return;
    setOcupado(true);
    try { await api.excluirColecao(dados._id); onApagada?.(); }
    catch (e: any) { avisar(e?.message || t('colecoes.erroSalvar')); setOcupado(false); }
  };

  const mover = async (indice: number, delta: -1 | 1) => {
    const alvo = indice + delta;
    if (ocupado || alvo < 0 || alvo >= dados.itens.length) return;
    const ordem = dados.itens.map(i => i._id);
    [ordem[indice], ordem[alvo]] = [ordem[alvo], ordem[indice]];
    setOcupado(true);
    try { await api.reordenarColecao(dados._id, ordem); }
    catch (e: any) { avisar(e?.code === 'colecao_mudou' ? t('colecoes.mudou') : (e?.message || t('colecoes.erroSalvar'))); }
    finally { await carregar(); setOcupado(false); }
  };

  const tirarItem = async (itemId: string) => {
    if (ocupado) return;
    setOcupado(true);
    try { await api.tirarItemDaColecao(dados._id, itemId); }
    catch (e: any) { avisar(e?.message || t('colecoes.erroSalvar')); }
    finally { await carregar(); setOcupado(false); }
  };

  return (
    <div className="h-full w-full bg-[var(--bg-color)] overflow-y-auto pb-40 scrollbar-hide">
      <div className="relative">
        <div className="aspect-[1200/630] w-full bg-zinc-900 overflow-hidden">
          {dados.cover_image
            ? <ImageWithFallback src={dados.cover_image} alt={dados.title} className="w-full h-full object-cover" />
            : <div className="w-full h-full bg-gradient-to-br from-rose-900/40 to-zinc-900" />}
          <div className="absolute inset-0 bg-gradient-to-t from-[var(--bg-color)] via-transparent to-black/30" />
        </div>
        <div className="absolute top-4 left-4" style={{ top: 'max(env(safe-area-inset-top, 0px), 16px)' }}>{voltar}</div>
      </div>

      <div className="px-6 md:px-12 -mt-10 relative">
        <h1 className="text-3xl md:text-5xl font-black tracking-tighter text-[var(--text-color)] break-words">{dados.title}</h1>
        <div className="flex items-center gap-3 mt-3">
          {dados.criador.avatar && <ImageWithFallback src={dados.criador.avatar} alt="" className="w-7 h-7 rounded-full object-cover" />}
          <p className="text-zinc-500 text-[11px] font-black uppercase tracking-widest">
            {dados.criador.nome ? `${t('colecoes.por')} ${dados.criador.nome} · ` : ''}{dados.itens.filter(ehAbrivel).length} {t('colecoes.itens')}
          </p>
        </div>
        {dados.description && <p className="mt-4 text-sm text-zinc-400 whitespace-pre-line break-words">{dados.description}</p>}

        <div className="flex flex-wrap gap-3 mt-6">
          <button onClick={compartilhar} className="px-5 py-3 rounded-2xl bg-rose-600 text-white text-xs font-black uppercase tracking-widest flex items-center gap-2">
            <Share2 size={14} /> {t('colecoes.compartilhar')}
          </button>
          {ehDono && !editando && (
            <button onClick={abrirEdicao} className="px-5 py-3 rounded-2xl bg-white/5 border border-white/10 text-[var(--text-color)] text-xs font-black uppercase tracking-widest flex items-center gap-2">
              <Pencil size={14} /> {t('colecoes.editar')}
            </button>
          )}
          {!user && onEntrar && (
            <button onClick={onEntrar} className="px-5 py-3 rounded-2xl bg-white/5 border border-white/10 text-[var(--text-color)] text-xs font-black uppercase tracking-widest">
              {t('colecoes.entrar')}
            </button>
          )}
        </div>
        {aviso && <p role="status" className="mt-3 text-xs font-bold text-amber-400">{aviso}</p>}

        {ehDono && editando && (
          <section aria-label={t('colecoes.editar')} className="mt-6 p-5 rounded-3xl bg-white/5 border border-white/10 space-y-4">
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
              <div className="flex flex-wrap items-center gap-3 mt-1">
                <button type="button" onClick={() => arquivoRef.current?.click()} className="px-4 py-2.5 rounded-xl bg-white/5 border border-white/10 text-xs font-black text-[var(--text-color)]">
                  {t('colecoes.escolherCapa')}
                </button>
                <input ref={arquivoRef} type="file" accept="image/jpeg,image/png,image/webp" aria-label={t('colecoes.campoCapa')} className="hidden" onChange={e => setCapa(e.target.files?.[0] ?? null)} />
                {capa && <span className="text-xs text-zinc-400 truncate max-w-[12rem]">{capa.name}</span>}
                {dados.cover_image && (
                  <button type="button" onClick={tirarCapa} disabled={ocupado} className="px-4 py-2.5 rounded-xl bg-rose-600/10 border border-rose-500/20 text-xs font-black text-rose-500">
                    {t('colecoes.tirarCapa')}
                  </button>
                )}
              </div>
              <p className="mt-2 text-[11px] text-zinc-500">{t('colecoes.capaDica')}</p>
            </div>
            <div className="flex flex-wrap gap-3 pt-2">
              <button onClick={salvar} disabled={ocupado || !titulo.trim()} className="px-6 py-3 rounded-2xl bg-rose-600 text-white text-xs font-black uppercase tracking-widest disabled:opacity-50">{t('colecoes.salvar')}</button>
              <button onClick={() => setEditando(false)} className="px-6 py-3 rounded-2xl bg-white/5 border border-white/10 text-[var(--text-color)] text-xs font-black uppercase tracking-widest">{t('colecoes.cancelar')}</button>
              <button onClick={apagar} disabled={ocupado} className="ml-auto px-5 py-3 rounded-2xl bg-rose-600/10 border border-rose-500/20 text-rose-500 text-xs font-black uppercase tracking-widest flex items-center gap-2 disabled:opacity-50">
                <Trash2 size={14} /> {t('colecoes.excluir')}
              </button>
            </div>
          </section>
        )}

        <ul className="mt-8 space-y-3">
          {dados.itens.map((item, indice) => (
            <li key={item._id} className="flex items-center gap-3 p-3 rounded-3xl bg-white/5 border border-white/5">
              {ehAbrivel(item) ? (
                <button onClick={() => onAbrirItem(item)} className="flex-1 min-w-0 flex items-center gap-4 text-left">
                  <div className="w-16 h-24 shrink-0 rounded-2xl overflow-hidden bg-black">
                    <ImageWithFallback src={item.capitulo?.capa || item.obra.cover_image} alt="" className="w-full h-full object-cover" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[var(--text-color)] font-black leading-tight break-words">
                      {item.tipo === 'capitulo' && item.capitulo ? item.capitulo.title : item.obra.title}
                    </p>
                    <p className="mt-1 text-[11px] text-zinc-500 font-bold uppercase tracking-widest break-words">
                      {item.tipo === 'capitulo' && item.capitulo
                        ? `${item.obra.title} · ${t('colecoes.capitulo')} ${item.capitulo.numero}`
                        : t('colecoes.obraInteira')}
                      {' · '}{NOME_BOTAO[item.contentType] ?? ''}
                    </p>
                    {item.pago && (
                      <p className="mt-1 inline-flex items-center gap-1 text-[10px] font-black text-amber-400 uppercase tracking-widest">
                        <Lock size={11} aria-label={t('colecoes.pago')} /> {t('common.premium')}
                      </p>
                    )}
                  </div>
                </button>
              ) : (
                <p className="flex-1 min-w-0 px-2 py-6 text-xs text-zinc-500 font-bold">{t('colecoes.indisponivel')}</p>
              )}
              {ehDono && (
                <div className="flex flex-col gap-1 shrink-0">
                  <button onClick={() => mover(indice, -1)} disabled={ocupado || indice === 0} aria-label={t('colecoes.subir')} className="p-2 rounded-full bg-white/5 text-zinc-400 hover:text-white disabled:opacity-30"><ArrowUp size={14} /></button>
                  <button onClick={() => mover(indice, 1)} disabled={ocupado || indice === dados.itens.length - 1} aria-label={t('colecoes.descer')} className="p-2 rounded-full bg-white/5 text-zinc-400 hover:text-white disabled:opacity-30"><ArrowDown size={14} /></button>
                  <button onClick={() => tirarItem(item._id)} disabled={ocupado} aria-label={t('colecoes.remover')} className="p-2 rounded-full bg-white/5 text-zinc-400 hover:text-rose-500 disabled:opacity-30"><X size={14} /></button>
                </div>
              )}
            </li>
          ))}
        </ul>

        {dados.itens.length === 0 && (
          <p className="py-12 text-center text-zinc-600 font-bold uppercase tracking-widest text-xs">
            {t('colecoes.semItens')}{ehDono ? ` ${t('colecoes.semItensDono')}` : ''}
          </p>
        )}

        {ehDono && (
          <button onClick={() => setAdicionando(true)} className="mt-6 w-full py-4 rounded-3xl bg-white/5 border border-dashed border-white/20 text-[var(--text-color)] text-xs font-black uppercase tracking-widest flex items-center justify-center gap-2">
            <Plus size={16} /> {t('colecoes.adicionar')}
          </button>
        )}
      </div>

      {ehDono && adicionando && (
        <SeletorDeItens
          colecaoId={dados._id}
          onAdicionado={carregar}
          onClose={() => setAdicionando(false)}
        />
      )}
    </div>
  );
};

export default ColecaoTela;
