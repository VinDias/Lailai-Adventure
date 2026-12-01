import React from 'react';
import { useT } from '../contexts/I18nContext';

/**
 * Cartão de retorno do checkout do Bilhete de Cinema (Fase 7, frente C).
 * App.tsx mostra quando o boot detecta `?bilhete=success`. O acesso é liberado
 * pelo webhook do Stripe, que pode levar alguns segundos: o texto avisa.
 * Visual e posição copiados de components/SuperReaderThanks.tsx.
 */
const BilheteThanks: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const t = useT();
  return (
    <div data-testid="bilhete-thanks" className="fixed left-0 right-0 z-[1600] p-4 animate-apple" style={{ bottom: 'calc(7rem + env(safe-area-inset-bottom, 0px))' }}>
      <div className="max-w-md mx-auto bg-[#141416] border border-white/10 rounded-3xl p-5 shadow-2xl">
        <p className="text-sm font-black text-white mb-1">{t('bilhete.obrigadoTitulo')}</p>
        <p className="text-sm text-zinc-400 leading-relaxed mb-4">{t('bilhete.obrigadoCorpo')}</p>
        <button onClick={onClose} className="w-full py-3 bg-rose-600 hover:bg-rose-500 text-white font-black rounded-2xl text-xs uppercase tracking-widest transition-all">
          {t('bilhete.fechar')}
        </button>
      </div>
    </div>
  );
};

export default BilheteThanks;
