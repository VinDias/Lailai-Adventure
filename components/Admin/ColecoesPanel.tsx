import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../services/api';
import ImageWithFallback from '../ImageWithFallback';

/**
 * Moderação das coleções (projeto 806283 da 99): qualquer usuário cadastrado
 * pode subir uma capa, então o administrador precisa achar a coleção e tirar a
 * capa imprópria ou a coleção inteira. É só isso: quem edita é o dono. Cada
 * ação fica no registro de ações do admin. Em português, como o resto do painel.
 */
type Linha = { _id: string; title: string; description: string; cover_image: string; total: number; criador: string; createdAt: string };

const ColecoesPanel: React.FC = () => {
  const [q, setQ] = useState('');
  const [pagina, setPagina] = useState(1);
  const [itens, setItens] = useState<Linha[]>([]);
  const [temMais, setTemMais] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    try {
      const r = await api.adminColecoes(q.trim(), pagina);
      setItens(r.itens);
      setTemMais(r.temMais);
      setAviso(r.aviso || null);
      setErro(null);
    } catch (e: any) { setErro(e?.message || 'Não foi possível carregar as coleções.'); }
  }, [q, pagina]);

  useEffect(() => {
    const espera = setTimeout(carregar, 250);
    return () => clearTimeout(espera);
  }, [carregar]);

  const tirarCapa = async (c: Linha) => {
    if (ocupado || !window.confirm(`Tirar a capa da coleção "${c.title}"?`)) return;
    setOcupado(c._id);
    try { await api.adminTirarCapaDaColecao(c._id); await carregar(); }
    catch (e: any) { setErro(e?.message || 'Não foi possível tirar a capa.'); }
    finally { setOcupado(null); }
  };

  const apagar = async (c: Linha) => {
    if (ocupado || !window.confirm(`Apagar a coleção "${c.title}"? O link dela deixa de funcionar.`)) return;
    setOcupado(c._id);
    try { await api.adminExcluirColecao(c._id); await carregar(); }
    catch (e: any) { setErro(e?.message || 'Não foi possível apagar a coleção.'); }
    finally { setOcupado(null); }
  };

  return (
    <div className="space-y-6">
      <header>
        <h2 className="text-3xl font-black tracking-tighter">Coleções</h2>
        <p className="text-zinc-500 text-xs mt-1">Remova a capa imprópria ou a coleção inteira. Quem edita é o dono.</p>
      </header>
      <input value={q} onChange={e => { setQ(e.target.value); setPagina(1); }} placeholder="Buscar pelo título ou pelo nome de quem criou" aria-label="Buscar coleção pelo título"
        className="w-full max-w-md bg-white/5 border border-white/10 rounded-2xl px-4 py-3 text-sm" />
      {aviso && <p role="status" className="text-xs font-bold text-amber-400">{aviso}</p>}
      {erro && <p role="alert" className="text-xs font-bold text-rose-400">{erro}</p>}
      <ul className="space-y-3">
        {itens.map(c => (
          <li key={c._id} className="flex items-center gap-4 p-3 rounded-3xl bg-white/5 border border-white/5">
            <div className="w-32 aspect-[1200/630] shrink-0 rounded-2xl overflow-hidden bg-zinc-900">
              {c.cover_image ? <ImageWithFallback src={c.cover_image} alt={`Capa de ${c.title}`} className="w-full h-full object-cover" /> : <div className="w-full h-full flex items-center justify-center text-[10px] text-zinc-600">sem capa</div>}
            </div>
            <div className="flex-1 min-w-0">
              <p className="font-black leading-tight break-words">{c.title}</p>
              <p className="text-[11px] text-zinc-500 mt-1">por {c.criador || '—'} · {c.total} itens · {new Date(c.createdAt).toLocaleDateString('pt-BR')}</p>
              {c.description && <p className="text-xs text-zinc-400 mt-1 break-words line-clamp-2">{c.description}</p>}
            </div>
            <div className="flex flex-col gap-2 shrink-0">
              {c.cover_image && (
                <button onClick={() => tirarCapa(c)} disabled={ocupado === c._id} className="px-4 py-2 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-400 text-xs font-black disabled:opacity-50">Tirar capa</button>
              )}
              <button onClick={() => apagar(c)} disabled={ocupado === c._id} className="px-4 py-2 rounded-xl bg-rose-600/10 border border-rose-500/30 text-rose-500 text-xs font-black disabled:opacity-50">Apagar coleção</button>
            </div>
          </li>
        ))}
      </ul>
      {itens.length === 0 && !erro && <p className="text-zinc-600 text-xs font-bold uppercase tracking-widest">Nenhuma coleção encontrada.</p>}
      <div className="flex gap-3">
        <button onClick={() => setPagina(p => Math.max(1, p - 1))} disabled={pagina === 1} className="px-4 py-2 rounded-xl bg-white/5 border border-white/10 text-xs font-black disabled:opacity-40">Anterior</button>
        <button onClick={() => setPagina(p => p + 1)} disabled={!temMais} className="px-4 py-2 rounded-xl bg-white/5 border border-white/10 text-xs font-black disabled:opacity-40">Próxima</button>
      </div>
    </div>
  );
};

export default ColecoesPanel;
