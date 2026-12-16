import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { useI18n, useT } from '../contexts/I18nContext';
import { useCamadaVoltar } from '../utils/pilhaVoltar';

/**
 * Lorwriter dentro da Lorflux (Fase 8, frente 3): o build servido pelo próprio
 * server.js em /lorwriter/, numa moldura da mesma origem, aberto pela aba do Meu
 * Estúdio. A sessão é o cookie da Lorflux, sem segundo login.
 *
 * A moldura fica ACIMA do App de propósito: desmontá-la perde o texto que ainda
 * não foi gravado. Fechar, trocar de tela, voltar do Android e até a sessão
 * expirar só a escondem ou a deixam como está. Ela some em dois casos: o autor sai
 * da conta (com pergunta, se houver texto pendente) ou entra outra conta.
 */
interface Lorwriter {
  abrir: () => void;
  /** Conta logada agora (null = sem sessão). Conta diferente descarta a moldura da anterior. */
  definirConta: (id: string | null) => void;
  /** Antes de sair da conta: false = há texto não salvo e o autor quis ficar. */
  podeSair: () => boolean;
  encerrar: () => void;
}
const Contexto = createContext<Lorwriter>({ abrir: () => {}, definirConta: () => {}, podeSair: () => true, encerrar: () => {} });
export const useLorwriter = () => useContext(Contexto);

const IDIOMA_DO_LORWRITER = { pt: 'pt-BR', en: 'en', es: 'es', zh: 'zh' } as const;

export const LorwriterProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const t = useT();
  const { lang } = useI18n();
  const [estado, setEstado] = useState<'nunca' | 'aberto' | 'escondido'>('nunca');
  const moldura = useRef<HTMLIFrameElement>(null);
  const pendente = useRef(false);
  const conta = useRef<string | null>(null);
  const esconder = useCallback(() => setEstado('escondido'), []);
  useCamadaVoltar(estado === 'aberto', esconder);

  const abrir = useCallback(() => {
    // Primeira vez: nasce no idioma e no tema da Lorflux. Depois vale o que o
    // autor escolher dentro do Lorwriter.
    try {
      if (!localStorage.getItem('lorwriter:lang')) localStorage.setItem('lorwriter:lang', IDIOMA_DO_LORWRITER[lang]);
      if (!localStorage.getItem('lor-theme')) localStorage.setItem('lor-theme', localStorage.getItem('theme') === 'light' ? 'light' : 'dark');
    } catch { /* storage indisponível: o Lorwriter usa o padrão dele */ }
    setEstado('aberto');
  }, [lang]);
  const encerrar = useCallback(() => { pendente.current = false; setEstado('nunca'); }, []);
  const definirConta = useCallback((id: string | null) => {
    if (!id) return; // sessão expirada: o texto continua na moldura até a mesma conta voltar
    if (conta.current && conta.current !== id) encerrar();
    conta.current = id;
  }, [encerrar]);
  const podeSair = useCallback(() => !pendente.current || window.confirm(t('portal.lorwriter.pending')), [t]);

  useEffect(() => {
    const ouvir = (e: MessageEvent) => {
      if (e.origin !== window.location.origin || !moldura.current || e.source !== moldura.current.contentWindow) return;
      if (e.data?.type === 'lorwriter:pending') pendente.current = e.data.pending === true;
    };
    window.addEventListener('message', ouvir);
    return () => window.removeEventListener('message', ouvir);
  }, []);

  const valor = useMemo(() => ({ abrir, definirConta, podeSair, encerrar }), [abrir, definirConta, podeSair, encerrar]);
  return (
    <Contexto.Provider value={valor}>
      {children}
      {estado !== 'nunca' && (
        <div
          data-testid="lorwriter-no-estudio"
          className={`fixed inset-0 z-[3000] flex-col bg-[var(--bg-color)] ${estado === 'aberto' ? 'flex' : 'hidden'}`}
          style={{ paddingTop: 'env(safe-area-inset-top, 0px)', paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
        >
          <button
            type="button"
            onClick={esconder}
            className="flex h-11 shrink-0 items-center gap-2 px-4 text-sm font-bold text-[var(--text-color)] hover:text-rose-500 transition-colors"
          >
            <ArrowLeft size={18} /> {t('portal.lorwriter.back')}
          </button>
          <iframe ref={moldura} src="/lorwriter/" title="Lorwriter" allow="clipboard-write" className="w-full flex-1 border-0" />
        </div>
      )}
    </Contexto.Provider>
  );
};
