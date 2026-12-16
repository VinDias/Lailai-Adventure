import React, { useEffect, useState } from 'react';
import { useT } from '../../contexts/I18nContext';
import type { LugarDoAnuncio } from '../../utils/escolherAnuncio';
import { DADOS_DO_FORMATO, FORMATOS, avisoDeProporcao } from '../../shared/formatosAnuncio.mjs';

/**
 * Formato do anúncio no cadastro do Painel Admin (projeto 805228): a escolha
 * com a medida de cada formato, e a prévia no mesmo quadro e com o mesmo corte
 * (object-cover) de components/Ads.tsx e components/AdComponent.tsx. Mudou o
 * quadro lá, mude aqui.
 */
interface EscolhaProps {
  valor: LugarDoAnuncio | '';
  onMudar: (formato: LugarDoAnuncio) => void;
}

export const EscolhaDoFormato: React.FC<EscolhaProps> = ({ valor, onMudar }) => (
  <fieldset>
    <legend className="text-[10px] font-black text-zinc-500 uppercase tracking-widest block mb-2">Formato *</legend>
    <div className="grid grid-cols-1 min-[400px]:grid-cols-2 gap-3">
      {(FORMATOS as LugarDoAnuncio[]).map(f => {
        const d = DADOS_DO_FORMATO[f];
        const marcado = valor === f;
        return (
          <label key={f} className={`flex items-start gap-3 p-3 rounded-2xl border cursor-pointer transition-colors focus-within:ring-2 focus-within:ring-rose-500 ${marcado ? 'border-rose-500 bg-rose-600/10' : 'border-[var(--border-color)] hover:border-rose-500/50'}`}>
            <input type="radio" name="formato-do-anuncio" value={f} checked={marcado} onChange={() => onMudar(f)} aria-label={d.nome} className="mt-0.5 accent-rose-500 shrink-0" />
            <span className="min-w-0">
              <span className="block text-sm font-bold text-[var(--text-color)]">{d.nome}</span>
              <span className="block text-xs font-bold text-zinc-400">{d.medida}</span>
              <span className="block text-[11px] text-zinc-500 mt-1">{d.onde}</span>
            </span>
          </label>
        );
      })}
    </div>
  </fieldset>
);

interface PreviaProps {
  formato: LugarDoAnuncio;
  imagem: string;
  titulo?: string;
  anunciante?: string;
  link?: string;
}

export const PreviaDoAnuncio: React.FC<PreviaProps> = ({ formato, imagem, titulo, anunciante, link }) => {
  const t = useT();
  const [medidas, setMedidas] = useState<{ largura: number; altura: number } | null>(null);
  const [falhou, setFalhou] = useState(false);
  // Outra imagem: a medida da anterior não vale mais.
  useEffect(() => { setMedidas(null); setFalhou(false); }, [imagem]);

  const aviso = medidas ? avisoDeProporcao(medidas, formato) : null;
  const img = (
    <img
      src={imagem}
      alt="Prévia do anúncio"
      className="w-full h-full object-cover"
      onLoad={e => setMedidas({ largura: e.currentTarget.naturalWidth, altura: e.currentTarget.naturalHeight })}
      onError={() => { setMedidas(null); setFalhou(true); }}
    />
  );

  return (
    <div className="p-3 bg-black/30">
      {formato === 'banner' ? (
        <div data-testid="anuncio-previa" data-formato="banner" className="relative w-full aspect-video rounded-2xl overflow-hidden bg-zinc-900">
          {img}
          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent px-4 pt-8 pb-3 text-left">
            {titulo && <p className="text-white text-sm font-black leading-tight">{titulo}</p>}
            {anunciante && <p className="text-zinc-400 text-[10px] font-bold mt-0.5">{anunciante}</p>}
          </div>
          <div className="absolute top-2 right-2 px-2 py-0.5 bg-black/60 rounded text-[8px] font-black text-zinc-400 uppercase tracking-widest">{t('ads.sponsored')}</div>
        </div>
      ) : (
        <div data-testid="anuncio-previa" data-formato="tela_cheia" className="relative w-44 mx-auto aspect-[9/16] rounded-2xl overflow-hidden bg-zinc-900 border border-white/10">
          {img}
          <div className="absolute top-3 left-3 px-2 py-0.5 bg-amber-500 text-black text-[7px] font-black rounded-sm tracking-widest">{t('ads.sponsored')}</div>
          {link && <div className="absolute bottom-3 left-3 right-3 py-1.5 bg-white text-black text-[9px] font-black rounded-lg text-center">{t('ads.learnMore')}</div>}
        </div>
      )}
      <p className="text-[11px] text-zinc-400 font-bold text-center mt-2">
        Prévia em {DADOS_DO_FORMATO[formato].nome}{medidas ? `. Imagem de ${medidas.largura}x${medidas.altura}` : ''}. Clique para trocar.
      </p>
      {aviso && <p role="alert" data-testid="anuncio-aviso-proporcao" className="text-xs font-bold text-amber-400 mt-2">{aviso}</p>}
      {falhou && <p role="alert" className="text-xs font-bold text-amber-400 mt-2">A imagem não abriu. Confira o endereço ou envie o arquivo de novo.</p>}
    </div>
  );
};
