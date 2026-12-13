import React, { useState } from 'react';
import { api } from '../services/api';
import type { EdicaoResumo } from '../services/api';
import type { TFunction } from '../contexts/I18nContext';
import { useCamadaVoltar } from '../utils/pilhaVoltar';
import ImageWithFallback from './ImageWithFallback';

/**
 * Fase 8, item 1: edição pelo autor de obra NO AR e de capítulo NO AR de obra
 * de vídeo. O que se muda aqui vai para a edição pendente
 * (services/edicaoPublicadaService.js) e só vai ao ar quando o moderador
 * aprovar; até lá o leitor vê a versão atual (combinado com o cliente em
 * 11/12/2026).
 *
 *  - EdicaoPublicadoModal: título, sinopse e capa;
 *  - LinhaDaEdicao: estado da edição (rascunho, em análise, devolvida, com o
 *    motivo) e os botões de enviar e descartar.
 *
 * Capas e legendas por idioma da edição ficam no MidiaPorIdioma (`emEdicao`).
 */

type AlvoDaRota = 'obras' | 'episodios';

interface ModalProps {
  alvo: AlvoDaRota;
  item: any;
  edicao?: EdicaoResumo | null;
  t: TFunction;
  onClose: () => void;
  onSalvo: (edicao: EdicaoResumo) => void;
}

export const EdicaoPublicadoModal: React.FC<ModalProps> = ({ alvo, item, edicao, t, onClose, onSalvo }) => {
  const pendente = edicao?.mudancas;
  // O que a edição já tem guardado: só o que difere disto é enviado.
  const [base, setBase] = useState(() => ({
    titulo: (pendente?.title ?? item.title ?? '') as string,
    sinopse: (pendente?.description ?? item.description ?? '') as string,
  }));
  const [titulo, setTitulo] = useState<string>(base.titulo);
  const [sinopse, setSinopse] = useState<string>(base.sinopse);
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [capaNova, setCapaNova] = useState<string | undefined>(pendente?.capa);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const emAnalise = edicao?.status === 'enviada';

  useCamadaVoltar(true, onClose);

  const capaNoAr: string | undefined = alvo === 'obras' ? item.cover_image : item.thumbnail;
  const prefixo = alvo === 'obras' ? 'portal-edicao-obra' : 'portal-edicao-ep';

  const salvar = async (e: React.FormEvent) => {
    e.preventDefault();
    setSalvando(true);
    setErro(null);
    try {
      // Só o campo que mudou: a sinopse reenviada sem mudar seria traduzida de novo.
      const campos: { title?: string; description?: string } = {};
      if (titulo !== base.titulo) campos.title = titulo;
      if (sinopse !== base.sinopse) campos.description = sinopse;
      if (Object.keys(campos).length > 0) {
        const r = await api.salvarEdicaoTexto(alvo, String(item._id), campos);
        // O texto já está na edição: se a capa falhar abaixo, salvar de novo
        // manda só a capa (sem pagar outra tradução da sinopse).
        setBase({ titulo, sinopse });
        onSalvo(r.edicao);
      }
      if (arquivo) {
        const r = await api.enviarCapaDaEdicao(alvo, String(item._id), arquivo);
        setArquivo(null);
        setCapaNova(r.edicao?.mudancas?.capa);
        onSalvo(r.edicao);
      }
      onClose();
    } catch (err: any) {
      setErro(err?.message || t('portal.errors.generic'));
    } finally {
      setSalvando(false);
    }
  };

  const desfazerCapa = async () => {
    setSalvando(true);
    setErro(null);
    try {
      const r = await api.desfazerCapaDaEdicao(alvo, String(item._id));
      setCapaNova(undefined);
      onSalvo(r.edicao);
    } catch (err: any) {
      setErro(err?.message || t('portal.errors.generic'));
    } finally {
      setSalvando(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[1200] bg-black/70 backdrop-blur-md flex items-center justify-center p-6" role="dialog" aria-modal="true" data-testid={prefixo}>
      <form onSubmit={salvar} className="w-full max-w-md bg-[var(--card-bg,#18181b)] border border-white/10 p-8 rounded-[2.5rem] space-y-4 max-h-[92vh] overflow-y-auto">
        <div>
          <p className="text-[10px] font-black text-zinc-500 uppercase tracking-widest">{t(alvo === 'obras' ? 'edicao.editarObra' : 'edicao.editarCapitulo')}</p>
          <h2 className="text-xl font-black text-[var(--text-color)] break-words">{item.title}</h2>
        </div>
        <p data-testid={`${prefixo}-aviso`} className="text-xs font-bold text-amber-400">
          {emAnalise ? t('revisao.emAnalise') : t(alvo === 'obras' ? 'edicao.avisoObra' : 'edicao.avisoCapitulo')}
        </p>

        <div>
          <label htmlFor={`${prefixo}-titulo`} className="text-[10px] font-black text-zinc-500 uppercase tracking-widest block mb-1">{t('portal.works.titleField')}</label>
          <input id={`${prefixo}-titulo`} required disabled={emAnalise} value={titulo} onChange={e => setTitulo(e.target.value)} className="w-full bg-white/5 border border-white/10 rounded-2xl px-4 py-3 text-[var(--text-color)] disabled:opacity-50" />
        </div>

        <div>
          <label htmlFor={`${prefixo}-sinopse`} className="text-[10px] font-black text-zinc-500 uppercase tracking-widest block mb-1">{t('portal.works.descriptionField')}</label>
          <textarea id={`${prefixo}-sinopse`} disabled={emAnalise} value={sinopse} onChange={e => setSinopse(e.target.value)} className="w-full bg-white/5 border border-white/10 rounded-2xl px-4 py-3 text-[var(--text-color)] h-24 disabled:opacity-50" />
        </div>

        <div>
          <label htmlFor={`${prefixo}-capa`} className="text-[10px] font-black text-zinc-500 uppercase tracking-widest block mb-1">
            {t(alvo === 'obras' ? 'portal.works.coverField' : 'portal.works.thumbnailField')}
          </label>
          <div className="flex gap-3 items-end mb-2">
            {capaNoAr && <ImageWithFallback src={capaNoAr} className="w-16 h-16 rounded-xl object-cover" alt={item.title} />}
            {capaNova && (
              <div className="space-y-1">
                <ImageWithFallback data-testid={`${prefixo}-capa-nova`} src={capaNova} className="w-16 h-16 rounded-xl object-cover ring-2 ring-amber-400" alt={item.title} />
                <p className="text-[10px] text-amber-400 font-bold">{t('edicao.capaNova')}</p>
              </div>
            )}
          </div>
          {capaNova && !emAnalise && (
            <button type="button" onClick={desfazerCapa} disabled={salvando} className="text-[10px] font-black text-zinc-500 uppercase tracking-widest mb-2 disabled:opacity-50">
              {t('edicao.desfazerCapa')}
            </button>
          )}
          <input
            id={`${prefixo}-capa`}
            data-testid={`${prefixo}-capa`}
            type="file"
            accept="image/jpeg,image/png"
            disabled={emAnalise}
            onChange={e => setArquivo(e.target.files?.[0] ?? null)}
            className="w-full text-xs text-zinc-400"
          />
        </div>

        {erro && <p role="alert" className="text-rose-500 text-sm font-bold">{erro}</p>}

        <div className="flex gap-3 pt-2">
          <button type="button" onClick={onClose} className="flex-1 py-3 font-bold text-zinc-500">{t('portal.works.cancel')}</button>
          <button type="submit" data-testid={`${prefixo}-salvar`} disabled={salvando || emAnalise} className="flex-1 py-3 bg-rose-600 text-white font-black rounded-2xl disabled:opacity-50">
            {salvando ? '...' : t('edicao.salvar')}
          </button>
        </div>
      </form>
    </div>
  );
};

interface LinhaProps {
  edicao?: EdicaoResumo | null;
  ocupado: boolean;
  t: TFunction;
  testid: string;
  onEnviar: () => void;
  onDescartar: () => void;
}

/** Estado da edição de um item no ar. Nada a mostrar: não renderiza. */
export const LinhaDaEdicao: React.FC<LinhaProps> = ({ edicao, ocupado, t, testid, onEnviar, onDescartar }) => {
  if (!edicao || (edicao.total === 0 && !edicao.devolucao)) return null;
  const naFila = edicao.status === 'enviada';
  return (
    <div data-testid={testid} className="mt-2 space-y-1">
      <p className={`text-[10px] font-black uppercase tracking-widest ${naFila ? 'text-amber-500' : 'text-sky-400'}`}>
        {naFila ? t('revisao.emAnalise') : edicao.devolucao ? t('revisao.devolvida') : t('revisao.rascunho')}
        {' · '}{edicao.total} {t(edicao.total === 1 ? 'edicao.mudanca' : 'edicao.mudancas')}
      </p>
      {edicao.devolucao && !naFila && (
        <p className="text-xs text-rose-400 font-bold">{t('revisao.motivo')}: {edicao.devolucao.motivo}</p>
      )}
      {!naFila && (
        <div className="flex gap-2 flex-wrap">
          {edicao.total > 0 && (
            <button onClick={onEnviar} disabled={ocupado} className="text-[10px] font-black text-emerald-400 uppercase tracking-widest disabled:opacity-50">
              {t('revisao.enviar')}
            </button>
          )}
          <button onClick={onDescartar} disabled={ocupado} className="text-[10px] font-black text-zinc-500 uppercase tracking-widest disabled:opacity-50">
            {t('revisao.descartar')}
          </button>
        </div>
      )}
    </div>
  );
};

export default EdicaoPublicadoModal;
