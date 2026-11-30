import React from 'react';
import { useT } from '../contexts/I18nContext';

/**
 * Selo "Lorflux Original" (Fase 7, frente C, item 3): obra própria da
 * Lorflux, que não sai do catálogo. O campo é `Series.isOriginal`; só o admin
 * liga (Gerenciar Conteúdo).
 */
const SeloOriginal: React.FC<{ className?: string }> = ({ className = '' }) => {
  const t = useT();
  return (
    <span
      data-testid="selo-original"
      className={`inline-block bg-gradient-to-r from-rose-600 to-amber-500 text-white text-[10px] font-black uppercase tracking-widest px-3 py-1.5 rounded-full shadow-lg ${className}`}
    >
      {t('bilhete.original')}
    </span>
  );
};

export default SeloOriginal;
