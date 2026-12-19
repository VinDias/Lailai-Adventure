import React, { useEffect, useRef, useState } from 'react';
import { X, ChevronLeft, Search } from 'lucide-react';
import { api } from '../../services/api';
import { NOME_ABA } from '../../utils/contentTypeLabels';

/**
 * Seletor do botão "+" da URL de destino do anúncio (projeto 805968 da 99).
 * Primeiro a busca das obras; escolhida a obra, o admin decide entre a obra
 * inteira e um capítulo (com busca por número ou título e "carregar mais",
 * para obra com muitos capítulos). Só devolve os IDs e os nomes: quem grava é
 * o cadastro do anúncio.
 */
export interface DestinoEscolhido {
  obraId: string;
  obraTitulo: string;
  capituloId: string | null;
  capituloRotulo: string | null;
}

interface Obra { _id: string; title: string; cover_image: string | null; content_type: string; isPublished: boolean }
interface Capitulo { _id: string; title: string; episode_number: number; publicado: boolean }

export const rotuloDoCapitulo = (c: { episode_number: number; title: string }) => `Capítulo ${c.episode_number}: ${c.title}`;

const ESPERA_DA_BUSCA_MS = 300;

/** Lista paginada com busca: a cada texto novo recomeça da página 1. */
function useListaPaginada<T>(carregar: (q: string, pagina: number) => Promise<{ itens: T[]; temMais: boolean; total?: number }>, ativo: boolean) {
  const [q, setQ] = useState('');
  const [itens, setItens] = useState<T[]>([]);
  const [pagina, setPagina] = useState(1);
  const [temMais, setTemMais] = useState(false);
  const [total, setTotal] = useState<number | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState('');
  // Resposta atrasada de uma busca anterior não sobrescreve a atual.
  const pedido = useRef(0);

  const buscar = async (texto: string, n: number) => {
    const meu = ++pedido.current;
    setCarregando(true);
    setErro('');
    try {
      const r = await carregar(texto, n);
      if (meu !== pedido.current) return;
      setItens(prev => (n === 1 ? r.itens : [...prev, ...r.itens]));
      setPagina(n);
      setTemMais(r.temMais);
      setTotal(typeof r.total === 'number' ? r.total : null);
    } catch (e: any) {
      if (meu === pedido.current) setErro(e?.message || 'Não foi possível carregar a lista.');
    } finally {
      if (meu === pedido.current) setCarregando(false);
    }
  };

  useEffect(() => {
    // Fora de vista (a outra etapa do seletor): esvazia, para a próxima obra
    // não mostrar os capítulos da anterior nem a busca velha.
    if (!ativo) { pedido.current++; setItens([]); setQ(''); setTemMais(false); setTotal(null); setCarregando(false); return; }
    const t = setTimeout(() => buscar(q, 1), q ? ESPERA_DA_BUSCA_MS : 0);
    return () => clearTimeout(t);
  }, [q, ativo]);

  return { q, setQ, itens, temMais, total, carregando, erro, carregarMais: () => buscar(q, pagina + 1) };
}

const SeletorObraAnuncio: React.FC<{ onEscolher: (d: DestinoEscolhido) => void; onFechar: () => void }> = ({ onEscolher, onFechar }) => {
  const [obra, setObra] = useState<Obra | null>(null);
  const obras = useListaPaginada<Obra>((q, n) => api.buscarObrasDoAnuncio(q, n), !obra);
  const capitulos = useListaPaginada<Capitulo>((q, n) => api.capitulosDaObraDoAnuncio(obra!._id, q, n), !!obra);

  const lista = obra ? capitulos : obras;
  const entrada = 'w-full bg-black/5 dark:bg-white/5 border border-[var(--border-color)] rounded-2xl pl-10 pr-4 py-3 text-[var(--text-color)] text-sm font-bold outline-none focus:border-rose-500';

  return (
    <div role="dialog" aria-label="Escolher obra da Lorflux" className="fixed inset-0 z-[6000] bg-black/70 flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="w-full sm:max-w-lg max-h-[90vh] flex flex-col bg-[var(--bg-color)] border border-[var(--border-color)] rounded-t-3xl sm:rounded-3xl p-5 gap-4">
        <div className="flex items-center gap-2">
          {obra && (
            <button type="button" onClick={() => setObra(null)} aria-label="Voltar para as obras" className="p-2 rounded-lg bg-white/5 text-zinc-400 hover:text-white"><ChevronLeft size={18} /></button>
          )}
          <h3 className="flex-1 text-lg font-black tracking-tight truncate">{obra ? obra.title : 'Escolher obra da Lorflux'}</h3>
          <button type="button" onClick={onFechar} aria-label="Fechar" className="p-2 rounded-lg bg-white/5 text-zinc-400 hover:text-white"><X size={18} /></button>
        </div>

        {obra && (
          <button
            type="button"
            data-testid="destino-obra-inteira"
            onClick={() => onEscolher({ obraId: obra._id, obraTitulo: obra.title, capituloId: null, capituloRotulo: null })}
            className="w-full py-3 rounded-2xl bg-rose-600 text-white text-sm font-black hover:bg-rose-500"
          >
            Abrir a obra inteira
          </button>
        )}
        {obra && <p className="text-[11px] text-zinc-500 font-bold -mt-2">Ou escolha um capítulo{capitulos.total !== null ? ` (${capitulos.total} no total)` : ''}:</p>}

        <div className="relative">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
          <input
            type="search"
            aria-label={obra ? 'Buscar capítulo' : 'Buscar obra'}
            placeholder={obra ? 'Número ou título do capítulo' : 'Nome da obra'}
            value={lista.q}
            onChange={e => lista.setQ(e.target.value)}
            className={entrada}
            autoFocus
          />
        </div>

        <ul className="flex-1 overflow-y-auto space-y-2 min-h-[120px]">
          {!obra && obras.itens.map(o => (
            <li key={o._id}>
              <button type="button" data-testid={`destino-obra-${o._id}`} onClick={() => setObra(o)} className="w-full flex items-center gap-3 p-2 rounded-2xl bg-white/5 hover:bg-white/10 text-left">
                {o.cover_image ? <img src={o.cover_image} alt="" className="w-10 h-14 object-cover rounded-lg shrink-0" /> : <div className="w-10 h-14 rounded-lg bg-zinc-800 shrink-0" />}
                <span className="flex-1 min-w-0">
                  <span className="block text-sm font-black truncate">{o.title}</span>
                  <span className="block text-[10px] font-black text-zinc-500 uppercase tracking-widest">
                    {NOME_ABA[o.content_type] ?? o.content_type}{!o.isPublished && ' · não publicada'}
                  </span>
                </span>
              </button>
            </li>
          ))}
          {obra && capitulos.itens.map(c => (
            <li key={c._id}>
              <button
                type="button"
                data-testid={`destino-capitulo-${c._id}`}
                onClick={() => onEscolher({ obraId: obra._id, obraTitulo: obra.title, capituloId: c._id, capituloRotulo: rotuloDoCapitulo(c) })}
                className="w-full p-3 rounded-2xl bg-white/5 hover:bg-white/10 text-left text-sm font-bold"
              >
                {rotuloDoCapitulo(c)}{!c.publicado && <span className="text-[10px] text-amber-400 font-black uppercase tracking-widest"> · não publicado</span>}
              </button>
            </li>
          ))}
          {!lista.carregando && !lista.erro && lista.itens.length === 0 && (
            <li className="text-sm text-zinc-500 font-bold text-center py-6">{obra ? 'Nenhum capítulo encontrado.' : 'Nenhuma obra encontrada.'}</li>
          )}
          {lista.erro && <li role="alert" className="text-sm text-rose-500 font-bold text-center py-2">{lista.erro}</li>}
          {lista.carregando && <li className="text-xs text-zinc-500 font-bold text-center py-2">Carregando...</li>}
        </ul>

        {lista.temMais && !lista.carregando && (
          <button type="button" onClick={lista.carregarMais} className="w-full py-3 rounded-2xl bg-white/5 text-sm font-black hover:bg-white/10">Carregar mais</button>
        )}
        {obra && !obra.isPublished && (
          <p className="text-[11px] text-amber-400 font-bold">Esta obra não está publicada: enquanto não for, o anúncio leva ao catálogo.</p>
        )}
      </div>
    </div>
  );
};

export default SeletorObraAnuncio;
