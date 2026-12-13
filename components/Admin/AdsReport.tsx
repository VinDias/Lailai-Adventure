import React, { useEffect, useState } from 'react';
import { api } from '../../services/api';

/**
 * Fase 7 B3 — relatório mensal de anúncios (admin, sempre em PT): impressões,
 * cliques e CTR, separados em anúncios de terceiros e promoção das produções
 * da Lorflux. O AdSense não aparece aqui (o Google mede por conta própria);
 * a receita dele é informada em Royalties.
 */
const currentPeriod = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
};
const pct = (v: number) => `${(v * 100).toFixed(2).replace('.', ',')}%`;

const Grupo: React.FC<{ titulo: string; dados: any }> = ({ titulo, dados }) => (
  <div className="bg-[var(--card-bg)] border border-[var(--border-color)] rounded-3xl overflow-x-auto mb-6">
    <div className="px-6 py-4 flex items-center justify-between border-b border-[var(--border-color)]">
      <h4 className="text-sm font-black">{titulo}</h4>
      <span className="text-[10px] font-black text-zinc-500 uppercase tracking-widest">
        {dados.impressions} imp · {dados.clicks} cliques · CTR {pct(dados.ctr)}
      </span>
    </div>
    <table className="w-full text-sm">
      <tbody>
        {dados.anuncios.length === 0 && (
          <tr><td className="px-6 py-6 text-center text-zinc-600 text-xs font-bold uppercase tracking-widest">Nenhum anúncio</td></tr>
        )}
        {dados.anuncios.map((a: any) => (
          <tr key={a.adId} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-4 py-3 border-b border-[var(--border-color)] last:border-0 sm:table-row">
            <td className="w-full font-bold sm:w-auto sm:px-6 sm:py-3">{a.title}{a.advertiser ? <span className="text-zinc-500 font-normal"> · {a.advertiser}</span> : null}</td>
            <td className="text-right font-black sm:px-6 sm:py-3">{a.impressions} imp</td>
            <td className="text-right font-black sm:px-6 sm:py-3">{a.clicks} cliques</td>
            <td className="text-right text-zinc-500 font-bold sm:px-6 sm:py-3">{pct(a.ctr)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

const AdsReport: React.FC = () => {
  const [period, setPeriod] = useState(currentPeriod());
  const [report, setReport] = useState<any>(null);
  const [erro, setErro] = useState('');

  useEffect(() => {
    let vivo = true;
    setErro('');
    api.getAdsReport(period)
      .then(r => { if (vivo) setReport(r); })
      .catch(() => { if (vivo) { setReport(null); setErro('Erro ao carregar o relatório de anúncios.'); } });
    return () => { vivo = false; };
  }, [period]);

  return (
    <div className="mt-10">
      <div className="flex items-center justify-between flex-wrap gap-3 mb-4">
        <h3 className="text-2xl font-black tracking-tighter">Relatório do mês</h3>
        <input
          type="month"
          aria-label="Mês do relatório de anúncios"
          value={period}
          onChange={e => e.target.value && setPeriod(e.target.value)}
          className="bg-black/5 dark:bg-white/5 border border-[var(--border-color)] rounded-2xl px-4 py-2 text-[var(--text-color)] text-sm font-bold outline-none focus:border-rose-500"
        />
      </div>
      {erro && <p className="text-rose-500 text-xs font-bold mb-3">{erro}</p>}
      {report && (
        <>
          <Grupo titulo="Anúncios de terceiros" dados={report.terceiros} />
          <Grupo titulo="Promoção das produções da Lorflux" dados={report.promocao} />
          <p className="text-[11px] text-zinc-500 font-bold">
            Google AdSense: o Google mede por conta própria. A receita dele é informada em Royalties e entra no repasse (60% autor, 40% Lorflux).
          </p>
        </>
      )}
    </div>
  );
};

export default AdsReport;
