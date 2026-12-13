import React, { useEffect, useState } from 'react';
import { Users, Mail, Ban, RefreshCw, Send, Plus } from 'lucide-react';
import { api } from '../../services/api';

/**
 * Gerenciamento de canais (Fase 5 Bloco 1, Task 10; Fase 5 Bloco 2, Task 8)
 * — admin, PT fixo. Duas peças do form de canal (spec do B1): campo
 * "E-mail do dono" (PUT ownerEmail — só admin processa essa branch,
 * routes/channels.js) e botão "Desativar canal" (POST /:id/desativar). Mais
 * a aba "Mensagens" por canal (GET/POST /admin/mensagens/:canalId).
 *
 * Fase 5 Bloco 2, Task 8 (higiene do Bloco 1 — conserto: desativar não tinha
 * inversa e o canal desativado simplesmente sumia da lista): a lista passa
 * a usar `GET /channels?includeInactive=true` (`api.listChannels(true)`),
 * que devolve TODOS os canais com `isActive` no shape — o badge "Inativo" e
 * o botão "Reativar canal" (POST /:id/reativar) vêm direto desse campo do
 * backend, sem estado local paralelo. Como o canal inativo continua na
 * lista, ele continua clicável e a aba Mensagens continua mostrando a
 * thread arquivada — a "porta de entrada" que sumia antes desta task.
 *
 * Pós-entrega da Fase 5 (pedido do Vin, 11/09): "Novo canal" aqui mesmo, com
 * o e-mail do ilustrador opcional (POST /channels com `ownerEmail`). Antes o
 * único jeito de criar era o "+ Canal" escondido no modal Nova Série, e o
 * canal nascia do admin, exigindo transferir depois nesta aba.
 */

interface CanalResumo {
  _id: string;
  name: string;
  isActive?: boolean;
}

const CanaisPanel: React.FC = () => {
  const [channels, setChannels] = useState<CanalResumo[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<any | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [ownerEmail, setOwnerEmail] = useState('');
  const [savingOwner, setSavingOwner] = useState(false);
  // { texto, erro } em vez de heurística sobre a string: a mensagem de 404 do
  // backend ("Usuário com esse e-mail não encontrado.") não contém "rro" e
  // renderizava verde como se fosse sucesso (achado da revisão da T10).
  const [ownerMsg, setOwnerMsg] = useState<{ texto: string; erro: boolean } | null>(null);
  const [deactivating, setDeactivating] = useState(false);
  const [reactivating, setReactivating] = useState(false);
  const [aba, setAba] = useState<'detalhes' | 'mensagens'>('detalhes');
  const [threads, setThreads] = useState<any[]>([]);
  const [loadingThreads, setLoadingThreads] = useState(false);
  const [novaMensagem, setNovaMensagem] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [novoNome, setNovoNome] = useState('');
  const [novoEmail, setNovoEmail] = useState('');
  const [criando, setCriando] = useState(false);
  const [criarMsg, setCriarMsg] = useState<{ texto: string; erro: boolean } | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      // includeInactive=true (Task 8): isActive vem sempre do backend, sem
      // hack de mesclar com o estado anterior.
      const list = await api.listChannels(true);
      setChannels(list as any[]);
    } catch {
      setChannels([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const abrirCanal = async (ch: CanalResumo) => {
    setAba('detalhes');
    setOwnerEmail('');
    setOwnerMsg(null);
    setThreads([]);
    setLoadingDetail(true);
    try {
      // GET /channels/:id enxerga canal inativo pra admin desde a Task 8 —
      // `full.isActive` já vem certo do backend, sem precisar mesclar com
      // o item da lista.
      const full = await api.getChannel(ch._id);
      setSelected(full);
    } catch {
      setSelected({ ...ch });
    } finally {
      setLoadingDetail(false);
    }
  };

  const criarCanal = async () => {
    if (!novoNome.trim()) return;
    setCriando(true);
    setCriarMsg(null);
    try {
      const email = novoEmail.trim();
      const ch = await api.createChannel({ name: novoNome.trim(), ...(email ? { ownerEmail: email } : {}) });
      setNovoNome('');
      setNovoEmail('');
      setCriarMsg({ texto: email ? 'Canal criado e vinculado ao ilustrador!' : 'Canal criado!', erro: false });
      await load();
      await abrirCanal(ch);
    } catch (e: any) {
      setCriarMsg({ texto: e?.message || 'Erro ao criar canal.', erro: true });
    } finally {
      setCriando(false);
    }
  };

  const salvarOwnerEmail = async () => {
    if (!selected || !ownerEmail.trim()) return;
    setSavingOwner(true);
    setOwnerMsg(null);
    try {
      const updated = await api.updateChannelAdmin(selected._id, { ownerEmail: ownerEmail.trim() });
      setSelected((s: any) => (s ? { ...s, ownerId: updated.ownerId } : s));
      setOwnerEmail('');
      setOwnerMsg({ texto: 'Dono do canal atualizado!', erro: false });
    } catch (e: any) {
      setOwnerMsg({ texto: e?.message || 'Erro ao transferir o canal.', erro: true });
    } finally {
      setSavingOwner(false);
    }
  };

  const desativar = async () => {
    if (!selected) return;
    if (!confirm(`Desativar o canal "${selected.name}"? O dono poderá pedir a exclusão da conta depois disso.`)) return;
    setDeactivating(true);
    try {
      await api.desativarCanal(selected._id);
      setSelected((s: any) => (s ? { ...s, isActive: false } : s));
      setChannels(prev => prev.map(c => (c._id === selected._id ? { ...c, isActive: false } : c)));
    } catch {
      alert('Erro ao desativar canal.');
    } finally {
      setDeactivating(false);
    }
  };

  // Fase 5 Bloco 2, Task 8: inverso de desativar — NÃO desarquiva nenhuma
  // thread de mensagens (a thread arquivada era do ex-dono; o dono atual já
  // tem a própria vigente) — ver comentário de routes/channels.js
  // POST /:id/reativar.
  const reativar = async () => {
    if (!selected) return;
    if (!confirm(`Reativar o canal "${selected.name}"?`)) return;
    setReactivating(true);
    try {
      await api.reativarCanal(selected._id);
      setSelected((s: any) => (s ? { ...s, isActive: true } : s));
      setChannels(prev => prev.map(c => (c._id === selected._id ? { ...c, isActive: true } : c)));
    } catch {
      alert('Erro ao reativar canal.');
    } finally {
      setReactivating(false);
    }
  };

  const carregarMensagens = async (canalId: string) => {
    setLoadingThreads(true);
    try {
      const { threads: t } = await api.getAdminMensagensCanal(canalId);
      setThreads(t);
    } catch {
      setThreads([]);
    } finally {
      setLoadingThreads(false);
    }
  };

  const abrirAbaMensagens = () => {
    setAba('mensagens');
    if (selected) carregarMensagens(selected._id);
  };

  const enviarMensagem = async () => {
    if (!selected || !novaMensagem.trim()) return;
    setEnviando(true);
    try {
      await api.sendAdminMensagem(selected._id, { texto: novaMensagem.trim() });
      setNovaMensagem('');
      await carregarMensagens(selected._id);
    } catch {
      alert('Erro ao enviar mensagem.');
    } finally {
      setEnviando(false);
    }
  };

  return (
    <div className="max-w-5xl animate-apple">
      <h2 className="text-2xl sm:text-4xl font-black tracking-tighter mb-8 flex items-center gap-3">
        <Users size={32} className="text-rose-500" /> Canais
      </h2>

      <div className="bg-[var(--card-bg)] border border-[var(--border-color)] rounded-3xl p-6 mb-8">
        <p className="text-[10px] font-black text-zinc-500 uppercase tracking-widest mb-3">Novo canal</p>
        <div className="flex gap-2 flex-wrap">
          <input
            type="text"
            value={novoNome}
            onChange={e => setNovoNome(e.target.value)}
            placeholder="Nome do canal"
            className="flex-1 min-w-[180px] bg-black/5 dark:bg-white/5 border border-[var(--border-color)] rounded-2xl px-4 py-3 text-[var(--text-color)] text-sm font-bold outline-none focus:border-rose-500 transition-colors"
          />
          <input
            type="email"
            value={novoEmail}
            onChange={e => setNovoEmail(e.target.value)}
            placeholder="E-mail do ilustrador (opcional)"
            className="flex-1 min-w-[220px] bg-black/5 dark:bg-white/5 border border-[var(--border-color)] rounded-2xl px-4 py-3 text-[var(--text-color)] text-sm font-bold outline-none focus:border-rose-500 transition-colors"
          />
          <button
            onClick={criarCanal}
            disabled={criando || !novoNome.trim()}
            className="flex items-center gap-2 px-5 py-3 bg-rose-600 rounded-2xl text-xs font-black uppercase tracking-widest hover:bg-rose-500 transition-all disabled:opacity-50"
          >
            <Plus size={14} /> {criando ? '...' : 'Criar canal'}
          </button>
        </div>
        <p className="text-xs text-zinc-500 mt-2">Com o e-mail, o canal já nasce do ilustrador e o Meu Estúdio aparece na Conta dele. A pessoa precisa ter cadastro no app.</p>
        {criarMsg && <p className={`text-xs font-bold mt-2 ${criarMsg.erro ? 'text-rose-500' : 'text-emerald-400'}`}>{criarMsg.texto}</p>}
      </div>

      <div className="flex flex-col gap-8 md:flex-row md:items-start">
        <div className="w-full md:w-72 shrink-0 bg-[var(--card-bg)] border border-[var(--border-color)] rounded-3xl overflow-hidden">
          {loading ? (
            <div className="p-8 text-center text-zinc-600 text-xs font-black uppercase tracking-widest">Carregando...</div>
          ) : channels.length === 0 ? (
            <div className="p-8 text-center text-zinc-600 text-xs font-black uppercase tracking-widest">Nenhum canal</div>
          ) : (
            <div className="divide-y divide-white/5">
              {channels.map(ch => (
                <button
                  key={ch._id}
                  onClick={() => abrirCanal(ch)}
                  className={`w-full text-left px-5 py-4 hover:bg-white/5 transition-all ${selected?._id === ch._id ? 'bg-white/5' : ''}`}
                >
                  <p className="font-bold text-sm text-[var(--text-color)]">{ch.name}</p>
                  {ch.isActive === false && <span className="text-[10px] font-black uppercase tracking-widest text-zinc-600">Inativo</span>}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex-1 min-w-0">
          {!selected ? (
            <p className="text-zinc-600 text-sm font-bold">Selecione um canal na lista.</p>
          ) : loadingDetail ? (
            <div className="flex items-center justify-center h-40"><div className="w-8 h-8 border-4 border-rose-500/20 border-t-rose-500 rounded-full animate-spin" /></div>
          ) : (
            <div className="bg-[var(--card-bg)] border border-[var(--border-color)] rounded-3xl p-8">
              <div className="flex items-center justify-between mb-6 flex-wrap gap-3">
                <div>
                  <h3 className="text-2xl font-black tracking-tighter">{selected.name}</h3>
                  {selected.isActive === false && <span className="text-[10px] font-black uppercase tracking-widest text-rose-500">Canal inativo</span>}
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={() => setAba('detalhes')}
                    className={`px-4 py-2 rounded-xl text-xs font-black uppercase tracking-widest transition-all ${aba === 'detalhes' ? 'bg-rose-600 text-white' : 'bg-white/5 text-zinc-400 hover:bg-white/10'}`}
                  >
                    Detalhes
                  </button>
                  <button
                    onClick={abrirAbaMensagens}
                    className={`px-4 py-2 rounded-xl text-xs font-black uppercase tracking-widest transition-all ${aba === 'mensagens' ? 'bg-rose-600 text-white' : 'bg-white/5 text-zinc-400 hover:bg-white/10'}`}
                  >
                    Mensagens
                  </button>
                </div>
              </div>

              {aba === 'detalhes' ? (
                <div className="space-y-6">
                  <p className="text-sm text-zinc-400">
                    Dono atual: <span className="font-bold text-[var(--text-color)]">{selected.ownerId?.nome || '—'}</span>
                  </p>

                  <div>
                    <label className="text-[10px] font-black text-zinc-500 uppercase tracking-widest block mb-2">
                      E-mail do dono (transferir titularidade)
                    </label>
                    <div className="flex gap-2 flex-wrap">
                      <input
                        type="email"
                        value={ownerEmail}
                        onChange={e => setOwnerEmail(e.target.value)}
                        placeholder="E-mail do novo dono"
                        className="flex-1 min-w-[220px] bg-black/5 dark:bg-white/5 border border-[var(--border-color)] rounded-2xl px-4 py-3 text-[var(--text-color)] text-sm font-bold outline-none focus:border-rose-500 transition-colors"
                      />
                      <button
                        onClick={salvarOwnerEmail}
                        disabled={savingOwner || !ownerEmail.trim()}
                        className="flex items-center gap-2 px-5 py-3 bg-rose-600 rounded-2xl text-xs font-black uppercase tracking-widest hover:bg-rose-500 transition-all disabled:opacity-50"
                      >
                        <Mail size={14} /> {savingOwner ? '...' : 'Transferir'}
                      </button>
                    </div>
                    {ownerMsg && <p className={`text-xs font-bold mt-2 ${ownerMsg.erro ? 'text-rose-500' : 'text-emerald-400'}`}>{ownerMsg.texto}</p>}
                  </div>

                  <div className="pt-4 border-t border-[var(--border-color)]">
                    {selected.isActive === false ? (
                      <button
                        onClick={reativar}
                        disabled={reactivating}
                        className="flex items-center gap-2 px-5 py-3 bg-emerald-600/10 border border-emerald-500/30 text-emerald-500 rounded-2xl text-xs font-black uppercase tracking-widest hover:bg-emerald-600/20 transition-all disabled:opacity-50"
                      >
                        <RefreshCw size={14} /> {reactivating ? 'Reativando...' : 'Reativar canal'}
                      </button>
                    ) : (
                      <button
                        onClick={desativar}
                        disabled={deactivating}
                        className="flex items-center gap-2 px-5 py-3 bg-rose-600/10 border border-rose-500/30 text-rose-500 rounded-2xl text-xs font-black uppercase tracking-widest hover:bg-rose-600/20 transition-all disabled:opacity-50"
                      >
                        <Ban size={14} /> {deactivating ? 'Desativando...' : 'Desativar canal'}
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div>
                  {loadingThreads ? (
                    <div className="flex items-center justify-center h-40"><div className="w-8 h-8 border-4 border-rose-500/20 border-t-rose-500 rounded-full animate-spin" /></div>
                  ) : threads.length === 0 ? (
                    <p className="text-zinc-600 text-sm font-bold mb-6">Nenhuma mensagem ainda.</p>
                  ) : (
                    <div className="space-y-6 mb-6 max-h-96 overflow-y-auto pr-2">
                      {threads.map((thread: any, i: number) => (
                        <div key={i} className={`rounded-2xl border p-4 ${thread.vigente ? 'border-[var(--border-color)]' : 'border-white/5 opacity-70'}`}>
                          <p className="text-[10px] font-black uppercase tracking-widest text-zinc-500 mb-3">
                            {thread.vigente ? 'Vigente' : `Arquivada em ${new Date(thread.arquivadaEm).toLocaleDateString('pt-BR')}`}
                          </p>
                          <div className="space-y-2">
                            {thread.mensagens.map((m: any) => (
                              <div key={m._id} className={`text-sm ${m.autorTipo === 'editor' ? 'text-rose-400' : 'text-[var(--text-color)]'}`}>
                                <span className="font-black text-[10px] uppercase tracking-widest">{m.autorTipo === 'editor' ? 'Editor' : 'Ilustrador'}:</span>{' '}
                                {m.texto}
                                {m.refTipo && (
                                  <span className="text-zinc-600 text-[10px] ml-2 font-bold uppercase tracking-widest">
                                    Sobre: {m.refTipo === 'series' ? 'série' : 'capítulo'}
                                  </span>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {selected.isActive !== false && (
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={novaMensagem}
                        onChange={e => setNovaMensagem(e.target.value)}
                        placeholder="Escreva sua mensagem..."
                        className="flex-1 bg-black/5 dark:bg-white/5 border border-[var(--border-color)] rounded-2xl px-4 py-3 text-[var(--text-color)] text-sm font-bold outline-none focus:border-rose-500 transition-colors"
                      />
                      <button
                        onClick={enviarMensagem}
                        disabled={enviando || !novaMensagem.trim()}
                        className="flex items-center gap-2 px-5 py-3 bg-rose-600 rounded-2xl text-xs font-black uppercase tracking-widest hover:bg-rose-500 transition-all disabled:opacity-50"
                      >
                        <Send size={14} /> Enviar
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default CanaisPanel;
