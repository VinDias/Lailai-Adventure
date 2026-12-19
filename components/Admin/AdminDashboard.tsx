
import React, { useState, useEffect, useRef } from 'react';
import { ViewMode } from '../../types';
import { api } from '../../services/api';
import { NOME_ABA } from '../../utils/contentTypeLabels';
import {
  Users, Layers, LayoutDashboard, LogOut,
  Trash2, ArrowUp, ArrowDown, DollarSign,
  Film, Plus, X, ThumbsUp, ThumbsDown, Eye, ChevronLeft, List, Camera,
  Megaphone, ToggleLeft, ToggleRight, ExternalLink, BookOpen, ImagePlus, Upload,
  CheckCircle2, AlertCircle, Settings, Music, Languages, Coins, Pencil, ClipboardCheck, ShieldAlert, RefreshCw
} from 'lucide-react';
import ImageWithFallback from '../ImageWithFallback';
import RoyaltiesPanel from './RoyaltiesPanel';
import AdsReport from './AdsReport';
import AprovacoesPanel from './AprovacoesPanel';
import CanaisPanel from './CanaisPanel';
import CuradoriaPanel from './CuradoriaPanel';
import ColecoesPanel from './ColecoesPanel';
import EnvioPastaEpisodio from '../EnvioEpisodio/EnvioPastaEpisodio';
import GradePaineis from '../EnvioEpisodio/GradePaineis';
import MidiaPorIdioma from '../MidiaPorIdioma';
import VideoDoAnuncio from './VideoDoAnuncio';
import SeletorObraAnuncio, { rotuloDoCapitulo } from './SeletorObraAnuncio';
import type { DestinoEscolhido } from './SeletorObraAnuncio';
import type { MudancaDoVideo } from './VideoDoAnuncio';
import { EscolhaDoFormato, PreviaDoAnuncio } from './FormatoDoAnuncio';
import type { LugarDoAnuncio } from '../../utils/escolherAnuncio';
import { DADOS_DO_FORMATO } from '../../shared/formatosAnuncio.mjs';
import { precoParaCents, centsParaPreco, diaParaIso, isoParaDia } from '../../utils/bilheteForm';
// Fonte ÚNICA dos 19 slugs do vocabulário fechado de tags (Fase 5 Bloco 2) —
// o TagsChipInput (admin/fila) importa o MESMO JSON que o backend
// (utils/tagsVocabulario.js), nunca uma lista duplicada (spec, "O
// vocabulário": "os chips do TagsChipInput usam o IMPORT do JSON").
import TAGS_VOCABULARIO from '../../utils/tagsVocabulario.json';
import { useTimersAgendados } from '../../hooks/useTimersAgendados';

const CONTENT_RATINGS = [
  { value: '', label: '— sem classificação —' },
  { value: 'kids', label: 'Kids' },
  { value: 'teen', label: 'Teen' },
  { value: 'young', label: 'Young' },
];

function isValidUrl(str: string) {
  try { return Boolean(str && new URL(str).protocol.startsWith('http')); } catch { return false; }
}

interface AdminProps {
  onLogout: () => void;
  currentSubView: ViewMode;
  setSubView: (v: ViewMode) => void;
}

const CONTENT_TYPES = [
  { value: 'hqcine', label: 'HQCine' },
  { value: 'vcine', label: 'VCine' },
  { value: 'hiqua', label: 'Hi-Qua' }
];

// Dia de lançamento da agenda — índice igual a Date.getDay() (0=domingo) e ao
// campo Series.releaseDay do backend (ver docs/superpowers/specs/2026-08-18-
// notificacoes-agenda-design.md, "Agenda — desenho").
const RELEASE_DAYS = [
  { value: 0, label: 'Domingo' },
  { value: 1, label: 'Segunda' },
  { value: 2, label: 'Terça' },
  { value: 3, label: 'Quarta' },
  { value: 4, label: 'Quinta' },
  { value: 5, label: 'Sexta' },
  { value: 6, label: 'Sábado' },
];

const AdminDashboard: React.FC<AdminProps> = ({ onLogout, currentSubView, setSubView }) => {
  // Timers de "mensagem e fecha": cancelados ao reabrir o mesmo modal e no
  // desmonte (tests/frontend/adminDashboardTimers.test.tsx).
  const { agendar, cancelar } = useTimersAgendados();
  const [stats, setStats] = useState<any>(null);
  const [contentList, setContentList] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreateModal, setShowCreateModal] = useState(false);
  // Badge da aba "Aprovações" (Fase 5 Bloco 1, Task 10) — buscado uma vez no
  // load do dashboard (independente da subview atual) e mantido em sincronia
  // pelo próprio AprovacoesPanel via onCountChange (refetch após ação).
  const [aprovacoesCount, setAprovacoesCount] = useState(0);
  // Badge "N não classificadas" (Fase 5 Bloco 2, Task 6) — MESMA resposta de
  // GET /admin/aprovacoes (routes/adminPortal.js devolve `naoClassificadas`
  // ao lado de `itens`); mantido em sincronia pelo próprio AprovacoesPanel
  // via onNaoClassificadasChange (refetch após aprovar/devolver).
  const [naoClassificadasCount, setNaoClassificadasCount] = useState(0);
  // Badge "Curadoria N" (Fase 5 Bloco 3, Task 7) — MESMA resposta de GET
  // /admin/aprovacoes (`curadoria.abertos`, routes/adminPortal.js): a fila da
  // curadoria não tem rota de contagem própria nem polling. Refeito após
  // qualquer ação do CuradoriaPanel (onChange).
  const [curadoriaCount, setCuradoriaCount] = useState(0);
  // `graves` vem na MESMA resposta e não pode ser descartado: caso grave é
  // prioridade máxima (regra 4 do Vin) e ficava visualmente igual a um normal.
  const [curadoriaGraves, setCuradoriaGraves] = useState(0);

  // Série selecionada para gerenciar episódios
  const [selectedSeries, setSelectedSeries] = useState<any>(null);
  const [episodes, setEpisodes] = useState<any[]>([]);
  const [loadingEpisodes, setLoadingEpisodes] = useState(false);
  const [showEpisodeModal, setShowEpisodeModal] = useState(false);
  const [newEpisode, setNewEpisode] = useState({
    episode_number: 1, title: '', description: '',
    thumbnail: '', video_url: '', bunnyVideoId: '', isPremium: false
  });
  const [creatingEpisode, setCreatingEpisode] = useState(false);
  const [episodeMsg, setEpisodeMsg] = useState('');

  // Estado do formulário de nova série
  const [newSeries, setNewSeries] = useState({
    title: '', genre: '', description: '',
    cover_image: '', content_type: 'hqcine', isPremium: false, channelId: '',
    releaseDay: null as number | null,
    tags: [] as string[],
    // Classificação etária OFICIAL (Fase 5 Bloco 2, Task 6) — só o Master
    // define; '' vira null no payload (ver handleCreateSeries).
    content_rating: '' as '' | 'kids' | 'teen' | 'young',
  });
  // Canais de ilustradores (Fase 3 — atribuição de royalties por obra)
  const [channels, setChannels] = useState<any[]>([]);
  const [newChannelName, setNewChannelName] = useState('');
  const [creatingChannel, setCreatingChannel] = useState(false);

  // Edição de série existente (título/gênero/descrição sem recriar)
  const [editingSeries, setEditingSeries] = useState<any>(null);
  const [editSeriesForm, setEditSeriesForm] = useState({
    title: '', genre: '', description: '', isPremium: false, channelId: '',
    releaseDay: null as number | null, tags: [] as string[],
    content_rating: '' as '' | 'kids' | 'teen' | 'young',
    // Bilhete de Cinema (Fase 7, frente C): preço em reais e data como texto.
    isFechada: false, bilhetePreco: '', isOriginal: false, licencaAte: '',
  });
  const [savingSeries, setSavingSeries] = useState(false);
  const [editSeriesMsg, setEditSeriesMsg] = useState('');

  // Edição de episódio existente (título/descrição)
  const [editingEpisode, setEditingEpisode] = useState<any>(null);
  const [editEpisodeForm, setEditEpisodeForm] = useState({ title: '', description: '', isPremium: false });
  const [savingEpisode, setSavingEpisode] = useState(false);
  const [editEpisodeMsg, setEditEpisodeMsg] = useState('');

  const openEditSeries = (item: any) => {
    cancelar('editarSerie');
    setEditingSeries(item);
    setEditSeriesForm({
      title: item.title ?? '',
      genre: item.genre ?? '',
      description: item.description ?? '',
      isPremium: Boolean(item.isPremium),
      channelId: item.channelId ?? '',
      releaseDay: item.releaseDay === undefined ? null : item.releaseDay,
      tags: Array.isArray(item.tags) ? item.tags : [],
      content_rating: item.content_rating ?? '',
      isFechada: Boolean(item.isFechada),
      bilhetePreco: centsParaPreco(item.bilhetePrecoCents),
      isOriginal: Boolean(item.isOriginal),
      licencaAte: isoParaDia(item.licencaAte),
    });
    setEditSeriesMsg('');
    api.listChannels().then(setChannels).catch(() => setChannels([]));
  };

  const handleSaveSeriesEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingSeries) return;
    const precoCents = precoParaCents(editSeriesForm.bilhetePreco);
    if (Number.isNaN(precoCents)) {
      setEditSeriesMsg('Erro: o preço do bilhete deve ser um valor como 6,50.');
      return;
    }
    setSavingSeries(true);
    setEditSeriesMsg('');
    try {
      const id = editingSeries._id || editingSeries.id;
      const updated = await api.updateSeries(id, {
        isFechada: editSeriesForm.isFechada,
        bilhetePrecoCents: precoCents,
        isOriginal: editSeriesForm.isOriginal,
        licencaAte: diaParaIso(editSeriesForm.licencaAte),
        title: editSeriesForm.title,
        genre: editSeriesForm.genre,
        description: editSeriesForm.description,
        isPremium: editSeriesForm.isPremium,
        releaseDay: editSeriesForm.releaseDay,
        tags: editSeriesForm.tags,
        content_rating: editSeriesForm.content_rating || null,
        ...(editSeriesForm.channelId ? { channelId: editSeriesForm.channelId } : {}),
      });
      setContentList(prev => prev.map(s => (s._id || s.id) === id ? { ...s, ...updated } : s));
      setEditSeriesMsg('Série atualizada!');
      // Dívida T6 (2): a edição pode ter mudado content_rating — refetch do
      // badge "N não classificadas" pra não ficar stale.
      refetchAprovacoesBadges();
      agendar('editarSerie', () => setEditingSeries(null), 900);
    } catch (err: any) {
      setEditSeriesMsg(`Erro ao salvar a série. ${err?.message ?? ''}`.trim());
    } finally {
      setSavingSeries(false);
    }
  };

  const openEditEpisode = (ep: any) => {
    cancelar('editarEpisodio');
    setEditingEpisode(ep);
    setEditEpisodeForm({
      title: ep.title ?? '',
      description: ep.description ?? '',
      isPremium: Boolean(ep.isPremium),
    });
    setEditEpisodeMsg('');
  };

  const handleSaveEpisodeEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingEpisode) return;
    setSavingEpisode(true);
    setEditEpisodeMsg('');
    try {
      const id = editingEpisode._id || editingEpisode.id;
      const updated = await api.updateEpisode(id, {
        title: editEpisodeForm.title,
        description: editEpisodeForm.description,
        isPremium: editEpisodeForm.isPremium,
      });
      setEpisodes(prev => prev.map(ep => (ep._id || ep.id) === id ? { ...ep, ...updated } : ep));
      setEditEpisodeMsg('Episódio atualizado!');
      agendar('editarEpisodio', () => setEditingEpisode(null), 900);
    } catch {
      setEditEpisodeMsg('Erro ao salvar o episódio.');
    } finally {
      setSavingEpisode(false);
    }
  };
  const [creating, setCreating] = useState(false);
  const [createMsg, setCreateMsg] = useState('');

  // Configurações Globais
  const [loadingSettings, setLoadingSettings] = useState(false);
  const [settingsMsg, setSettingsMsg] = useState('');
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsForm, setSettingsForm] = useState({
    adsense_client_id: '',
    adsense_slot_id: '',
    platform_tagline: '',
    bunny_cdn_base: '',
    premium_price_display: '',
    premium_cpm_rate: '',
    ad_skip_seconds: '',
    ad_frequency_feed: '',
    ad_frequency_webtoon: '',
    limite_paineis_episodio: '',
    limite_mb_episodio: '',
    limite_mb_video: '',
  });

  // Anúncios
  const [adsList, setAdsList] = useState<any[]>([]);
  const [loadingAds, setLoadingAds] = useState(false);
  const [showAdModal, setShowAdModal] = useState(false);
  const [editingAd, setEditingAd] = useState<any>(null);
  // `video_id`: vídeo enviado no cadastro (fase 8); `video_url`: o endereço
  // antigo digitado, que só aparece para ser tirado.
  const [adForm, setAdForm] = useState<{ title: string; image_url: string; video_url: string; video_id: string | null; link_url: string; destino: (DestinoEscolhido & { aviso?: string }) | null; advertiser: string; tipo: 'terceiro' | 'promocao'; formato: LugarDoAnuncio | ''; startsAt: string; endsAt: string }>({ title: '', image_url: '', video_url: '', video_id: null, link_url: '', destino: null, advertiser: '', tipo: 'terceiro', formato: '', startsAt: '', endsAt: '' });
  const [savingAd, setSavingAd] = useState(false);
  // Projeto 805968: o seletor de obra ou capítulo (botão "+" da URL de destino).
  const [seletorDeObraAberto, setSeletorDeObraAberto] = useState(false);
  const [adMsg, setAdMsg] = useState('');
  // Envio do vídeo em andamento (o salvar espera) e o vídeo que o anúncio tem salvo.
  const [videoDoAnuncioOcupado, setVideoDoAnuncioOcupado] = useState(false);
  const videoSalvoDoAnuncio = useRef<string | null>(null);

  // Painéis (Hi-Qua webtoon)
  const [selectedEpisode, setSelectedEpisode] = useState<any>(null);
  const [panelsList, setPanelsList] = useState<any[]>([]);
  // Frente A: envio da pasta inteira do episódio (mesmo componente do portal).
  const [envioPastaAberto, setEnvioPastaAberto] = useState(false);
  const [loadingPanels, setLoadingPanels] = useState(false);
  const [newPanelUrl, setNewPanelUrl] = useState('');
  const [addingPanel, setAddingPanel] = useState(false);

  // Usuários
  const [usersList, setUsersList] = useState<any[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [usersTotal, setUsersTotal] = useState(0);
  const [usersPage, setUsersPage] = useState(1);
  const [usersPages, setUsersPages] = useState(1);
  const [userFilter, setUserFilter] = useState<'all' | 'premium' | 'admin'>('all');

  // Upload de imagem de anúncio
  const adImageFileRef = useRef<HTMLInputElement>(null);
  const [uploadingAdImage, setUploadingAdImage] = useState(false);

  // Upload de thumbnail de série
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploadTargetId, setUploadTargetId] = useState<string | null>(null);
  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const [coverFile, setCoverFile] = useState<File | null>(null);

  // Upload de vídeo direto para Bunny Stream
  const videoFileInputRef = useRef<HTMLInputElement>(null);
  const [videoUploadTargetEp, setVideoUploadTargetEp] = useState<any>(null);
  const [uploadingVideoId, setUploadingVideoId] = useState<string | null>(null);
  const [dragOverEpId, setDragOverEpId] = useState<string | null>(null);
  const [checkingStatusId, setCheckingStatusId] = useState<string | null>(null);

  // Modal de thumbnail de episódio
  const [epThumbModal, setEpThumbModal] = useState<{ ep: any; url: string } | null>(null);
  const [savingEpThumb, setSavingEpThumb] = useState(false);
  const epThumbFileRef = useRef<HTMLInputElement>(null);


  // Batch upload de painéis
  // `lang` + `panelIndex`: painel alvo da camada, fixado no PRIMEIRO envio do
  // arquivo. Na retentativa o arquivo volta para o MESMO painel; sem isso, com
  // falhas salteadas (ex.: #3 e #7), o reenvio caia em #3 e #4 e sobrescrevia
  // o balao bom do #4.
  const [batchFiles, setBatchFiles] = useState<Array<{ file: File; preview: string; status: 'pending' | 'uploading' | 'done' | 'error'; url?: string; error?: string; lang?: string; panelIndex?: number; panelId?: string }>>([]);
  const [batchUploading, setBatchUploading] = useState(false);
  const [batchDragOver, setBatchDragOver] = useState(false);
  const batchInputRef = useRef<HTMLInputElement>(null);
  const [batchLanguage, setBatchLanguage] = useState<'original' | 'pt' | 'en' | 'es' | 'zh'>('original');

  // Legendas e capas por idioma (Fase 7, frente B)
  const [midiaIdioma, setMidiaIdioma] = useState<{ alvo: 'episodio' | 'obra'; item: any } | null>(null);

  // Editor de labels de faixas de áudio HLS
  const [audioLabelModal, setAudioLabelModal] = useState<{ ep: any } | null>(null);
  const [audioLabelsForm, setAudioLabelsForm] = useState<string[]>([]);
  const [savingAudioLabels, setSavingAudioLabels] = useState(false);

  // Editor de labels de idioma do webtoon (HI-QUA)

  useEffect(() => {
    setSelectedSeries(null);
    setSelectedEpisode(null);
    loadDashboard();
  }, [currentSubView]);

  // Badge de Aprovações: buscado uma vez no load do dashboard (spec — "GET
  // /aprovacoes no load do dashboard"), independente de qual subview está
  // ativa, para o número aparecer na sidebar mesmo sem abrir a aba. Extraído
  // numa função (Fase 5 Bloco 2, Task 8 — Dívida T6 (2)) para poder ser
  // chamada de novo depois de salvar uma série no PRÓPRIO admin
  // (handleSaveSeriesEdit/handleCreateSeries abaixo) — sem isso, o badge
  // "N não classificadas" ficava stale até o Master reabrir a tela (o
  // AprovacoesPanel já refetchava depois de aprovar/devolver, via
  // onNaoClassificadasChange; só faltava este caminho).
  const refetchAprovacoesBadges = () => {
    api.getAdminAprovacoes().then(r => {
      setAprovacoesCount(r.itens.length);
      setNaoClassificadasCount(r.naoClassificadas ?? 0);
      // Fase 5 Bloco 3: `curadoria` pode faltar (o backend degrada para zero
      // se a leitura da curadoria falhar — a Fila de Aprovação nunca cai por
      // causa dela).
      setCuradoriaCount(r.curadoria?.abertos ?? 0);
      setCuradoriaGraves(r.curadoria?.graves ?? 0);
    }).catch(() => {});
  };

  useEffect(() => {
    refetchAprovacoesBadges();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadDashboard = async () => {
    setLoading(true);
    try {
      if (currentSubView === ViewMode.ADMIN_DASHBOARD) {
        const s = await api.getAdminStats();
        setStats(s);
      }
      const result = await api.getAdminContent();
      setContentList(result.series ?? []);
    } catch (e) {
      console.error('Admin Load Error', e);
    } finally {
      setLoading(false);
    }
  };

  const handleSelectSeries = async (series: any) => {
    setSelectedSeries(series);
    setLoadingEpisodes(true);
    try {
      const eps = await api.getEpisodesBySeries(series._id || series.id);
      setEpisodes(eps);
      setNewEpisode(e => ({ ...e, episode_number: (eps.length || 0) + 1 }));
    } catch (e) {
      setEpisodes([]);
    } finally {
      setLoadingEpisodes(false);
    }
  };

  const handleCheckVideoStatus = async (ep: any) => {
    if (!ep.bunnyVideoId) return;
    const epId = ep._id || ep.id;
    setCheckingStatusId(epId);
    try {
      const { mongoStatus } = await api.checkBunnyVideoStatus(ep.bunnyVideoId);
      setEpisodes(prev => prev.map(e => (e._id || e.id) === epId ? { ...e, status: mongoStatus } : e));
    } catch {}
    setCheckingStatusId(null);
  };

  // Polling automático a cada 15s quando há episódios em processing
  useEffect(() => {
    if (!selectedSeries) return;
    const processing = episodes.filter(e => e.bunnyVideoId && e.status !== 'published');
    if (processing.length === 0) return;
    const interval = setInterval(() => {
      processing.forEach(ep => handleCheckVideoStatus(ep));
    }, 15000);
    return () => clearInterval(interval);
  }, [episodes, selectedSeries]);

  const handleReorder = async (id: string, direction: 'up' | 'down') => {
    const index = contentList.findIndex(i => (i._id || i.id) === id);
    if ((direction === 'up' && index === 0) || (direction === 'down' && index === contentList.length - 1)) return;

    const newList = [...contentList];
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    [newList[index], newList[targetIndex]] = [newList[targetIndex], newList[index]];
    const updated = newList.map((item, idx) => ({ ...item, order_index: idx }));
    setContentList(updated);

    try {
      await api.reorderContent(updated.map(i => ({ id: i._id || i.id, order_index: i.order_index })));
    } catch (e) { alert('Erro ao salvar nova ordem.'); }
  };

  const handleDelete = async (id: string) => {
    if (!confirm('Excluir permanentemente esta série e todos os episódios?')) return;
    try {
      await api.deleteSeries(id);
      setContentList(prev => prev.filter(i => (i._id || i.id) !== id));
    } catch (e) { alert('Erro ao excluir.'); }
  };

  const handleDeleteEpisode = async (id: string) => {
    if (!confirm('Excluir este episódio permanentemente?')) return;
    try {
      await api.deleteEpisode(id);
      setEpisodes(prev => prev.filter(e => (e._id || e.id) !== id));
    } catch (e) { alert('Erro ao excluir episódio.'); }
  };

  const handleSaveAudioLabels = async () => {
    if (!audioLabelModal) return;
    const epId = audioLabelModal.ep._id || audioLabelModal.ep.id;
    setSavingAudioLabels(true);
    try {
      await api.updateEpisodeAudio(epId, { hlsAudioLabels: audioLabelsForm.map(l => l.trim()) });
      setEpisodes(prev => prev.map(e => (e._id || e.id) === epId ? { ...e, hlsAudioLabels: audioLabelsForm } : e));
      setAudioLabelModal(null);
    } catch { alert('Erro ao salvar labels de áudio.'); }
    finally { setSavingAudioLabels(false); }
  };

  const handleOpenPanels = async (ep: any) => {
    setSelectedEpisode(ep);
    setLoadingPanels(true);
    setBatchFiles([]);
    try {
      const full = await api.getEpisode(ep._id || ep.id);
      setPanelsList(full.panels ?? []);
    } catch { setPanelsList([]); }
    finally { setLoadingPanels(false); }
  };

  const handleAddPanel = async () => {
    if (!newPanelUrl.trim() || !selectedEpisode) return;
    setAddingPanel(true);
    try {
      const nextOrder = panelsList.length + 1;
      const result = await api.addPanels(selectedEpisode._id || selectedEpisode.id, [{ image_url: newPanelUrl.trim(), order: nextOrder }]);
      setPanelsList(result.episode?.panels ?? [...panelsList, { image_url: newPanelUrl.trim(), order: nextOrder }]);
      setNewPanelUrl('');
    } catch { alert('Erro ao adicionar painel.'); }
    finally { setAddingPanel(false); }
  };

  const handleVideoFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !videoUploadTargetEp) return;
    const epId = videoUploadTargetEp._id || videoUploadTargetEp.id;
    setUploadingVideoId(epId);
    try {
      const result = await api.uploadVideoToBunny(file, epId, videoUploadTargetEp.title);
      setEpisodes(prev => prev.map(ep =>
        (ep._id || ep.id) === epId
          ? { ...ep, bunnyVideoId: result.bunnyVideoId, status: 'processing' }
          : ep
      ));
    } catch (err: any) {
      alert(`Erro ao enviar vídeo: ${err.message}`);
    } finally {
      setUploadingVideoId(null);
      setVideoUploadTargetEp(null);
    }
  };

  const handleEpVideoDrop = async (ep: any, file: File) => {
    if (!file.type.startsWith('video/')) return;
    const epId = ep._id || ep.id;
    setDragOverEpId(null);
    setUploadingVideoId(epId);
    try {
      const result = await api.uploadVideoToBunny(file, epId, ep.title);
      setEpisodes(prev => prev.map(e =>
        (e._id || e.id) === epId ? { ...e, bunnyVideoId: result.bunnyVideoId, status: 'processing' } : e
      ));
    } catch (err: any) {
      alert(`Erro ao enviar vídeo: ${err.message}`);
    } finally {
      setUploadingVideoId(null);
    }
  };


  const handleBatchFilesSelect = (incoming: FileList | File[]) => {
    const arr = Array.from(incoming).filter(f => f.type.startsWith('image/'));
    if (arr.length === 0) return;
    const newEntries = arr.map(f => ({ file: f, preview: URL.createObjectURL(f), status: 'pending' as const }));
    setBatchFiles(prev => [...prev, ...newEntries]);
  };

  /**
   * Índice do primeiro painel que ainda NÃO tem camada no idioma escolhido —
   * é daí que o próximo lote de camadas começa. Sem isso, cada lote voltava
   * ao painel #1 e sobrescrevia as camadas já enviadas (o índice usado era a
   * posição do arquivo DENTRO do lote), então quem subia as camadas em partes
   * perdia o trabalho anterior sem nenhum aviso.
   */
  const primeiroPainelSemCamada = (lang: string) => {
    const i = panelsList.findIndex(
      (p: any) => !(p.translationLayers ?? []).some((l: any) => l.language === lang)
    );
    return i === -1 ? 0 : i;
  };

  const handleBatchUpload = async () => {
    if (!selectedEpisode || batchUploading) return;
    const pending = batchFiles.filter(f => f.status === 'pending');
    if (pending.length === 0) return;

    const ehCamada = batchLanguage !== 'original';
    // Alvo de cada arquivo pendente. Retentativa (ja tem alvo neste idioma)
    // volta para o mesmo painel; arquivo novo vai a partir do primeiro painel
    // sem camada, depois dos que estao sendo reenviados.
    const temAlvo = (f: typeof pending[number]) => ehCamada && f.lang === batchLanguage && typeof f.panelIndex === 'number';
    const reservados = pending.filter(temAlvo).map(f => f.panelIndex as number);
    const novos = pending.filter(f => !temAlvo(f));
    let base = 0;
    if (ehCamada) {
      const depois = reservados.length > 0 ? Math.max(...reservados) + 1 : 0;
      const i = panelsList.findIndex((p: any, idx: number) =>
        idx >= depois && !(p.translationLayers ?? []).some((l: any) => l.language === batchLanguage));
      base = i === -1 ? (reservados.length > 0 ? panelsList.length : primeiroPainelSemCamada(batchLanguage)) : i;
      // Camada de idioma só existe sobre painel existente: avisa ANTES de
      // gastar upload no Bunny se não houver painel suficiente.
      const vagas = panelsList.length - base;
      if (novos.length > vagas) {
        setBatchFiles(prev => prev.map(f => f.status === 'pending'
          ? { ...f, status: 'error', error: `Cabem ${vagas} camada(s) a partir do painel #${base + 1} — o capítulo tem ${panelsList.length} painéis.` }
          : f));
        return;
      }
    }
    let k = 0;
    const alvos = pending.map(f => (temAlvo(f) ? (f.panelIndex as number) : base + k++));
    // `_id` do painel de cada alvo, como a tela o via quando o lote foi montado:
    // se um painel for apagado no meio, o servidor acha o painel pelo `_id` e
    // recusa o do apagado em vez de gravar no vizinho. Retentativa guarda o do
    // primeiro envio.
    const idsDosAlvos = pending.map((f, i) => (temAlvo(f) && f.panelId ? f.panelId : (panelsList[alvos[i]] as any)?._id as string | undefined));

    setBatchUploading(true);
    // Fica "enviando" até o balão (ou o painel) estar GRAVADO no episódio, não
    // só no Bunny: antes o arquivo virava "concluído" ao subir a imagem e, se a
    // gravação falhava, nada aparecia na tela.
    {
      let j = 0;
      setBatchFiles(prev => prev.map(f => {
        if (f.status !== 'pending') return f;
        const alvo = alvos[j++];
        return ehCamada
          ? { ...f, status: 'uploading', error: undefined, lang: batchLanguage, panelIndex: alvo, panelId: idsDosAlvos[j - 1] }
          : { ...f, status: 'uploading', error: undefined };
      }));
    }

    // Resultado final de cada arquivo pendente, na ordem do lote.
    const finais: Array<{ ok: boolean; url?: string; error?: string }> = pending.map(() => ({ ok: false, error: 'Sem resposta do servidor.' }));
    const epId = selectedEpisode._id || selectedEpisode.id;
    try {
      const slug = selectedSeries?.title?.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      const result = await api.uploadImagesBatchToBunny(pending.map(f => f.file), slug);
      pending.forEach((_, i) => {
        const r = result.results[i];
        finais[i] = !r ? { ok: false, error: 'Sem resposta do servidor.' }
          : r.success && r.url ? { ok: true, url: r.url }
          : { ok: false, error: r.error || 'Erro no envio da imagem.' };
      });

      // `i` é a posição do arquivo no lote; o painel alvo foi fixado acima
      // (no idioma original, os painéis são criados no fim da lista).
      const successItems = finais
        .map((r, i) => ({ ...r, pos: i, panelIndex: alvos[i], panelId: idsDosAlvos[i] }))
        .filter(item => item.ok && item.url);
      if (successItems.length > 0) {
        if (!ehCamada) {
          const panels = successItems.map((item, i) => ({ image_url: item.url!, order: panelsList.length + i + 1 }));
          try {
            const updated = await api.addPanels(epId, panels);
            setPanelsList(updated.episode?.panels ?? [...panelsList, ...panels]);
          } catch (err: any) {
            successItems.forEach(item => {
              finais[item.pos] = { ok: false, error: `Painel não gravado no capítulo: ${err?.message || 'erro do servidor'}.` };
            });
          }
        } else {
          // Cada balão é um pedido; o resultado de CADA um decide o status do
          // arquivo (Promise.all escondia todos se um falhasse).
          const gravados = await Promise.allSettled(
            successItems.map(item => (item.panelId
              ? api.updatePanelTranslation(epId, item.panelIndex, batchLanguage, item.url!, item.panelId)
              : api.updatePanelTranslation(epId, item.panelIndex, batchLanguage, item.url!)))
          );
          gravados.forEach((g, n) => {
            const item = successItems[n];
            if (g.status === 'rejected') {
              finais[item.pos] = {
                ok: false,
                error: `Balão ${batchLanguage.toUpperCase()} não gravado no painel #${item.panelIndex + 1}: ${(g.reason as any)?.message || 'erro do servidor'}.`,
              };
            }
          });
          // Recarrega a grade do servidor: mostra o que de fato ficou gravado.
          try {
            const full = await api.getEpisode(epId);
            setPanelsList(full.panels ?? panelsList);
          } catch { /* a fila já mostra o resultado de cada arquivo */ }
        }
      }
    } catch (err: any) {
      pending.forEach((_, i) => { finais[i] = { ok: false, error: err?.message || 'Erro no envio do lote.' }; });
    } finally {
      let j = 0;
      setBatchFiles(prev => prev.map(f => {
        if (f.status !== 'uploading') return f;
        const r = finais[j++];
        if (!r) return { ...f, status: 'error', error: 'Sem resposta do servidor.' };
        return r.ok ? { ...f, status: 'done', url: r.url, error: undefined } : { ...f, status: 'error', error: r.error };
      }));
      setBatchUploading(false);
    }
  };

  const loadUsers = async (page = usersPage, filter = userFilter) => {
    setLoadingUsers(true);
    try {
      const filters: any = {};
      if (filter === 'premium') filters.isPremium = true;
      if (filter === 'admin') filters.role = 'admin';
      const data = await api.getAdminUsers(page, filters);
      setUsersList(data.users);
      setUsersTotal(data.total);
      setUsersPages(data.pages);
      setUsersPage(data.page);
    } catch { setUsersList([]); }
    finally { setLoadingUsers(false); }
  };

  useEffect(() => {
    if (currentSubView === ViewMode.ADMIN_USERS || currentSubView === ViewMode.ADMIN_PAYMENTS) {
      loadUsers(1, userFilter);
    }
  }, [currentSubView]);

  const handleTogglePremium = async (user: any) => {
    try {
      const result = await api.toggleUserPremium(user._id || user.id);
      setUsersList(prev => prev.map(u => (u._id || u.id) === (user._id || user.id) ? { ...u, isPremium: result.isPremium } : u));
    } catch { alert('Erro ao atualizar premium.'); }
  };

  const handleToggleActive = async (user: any) => {
    try {
      await api.toggleUserActive(user._id || user.id, !user.isActive);
      setUsersList(prev => prev.map(u => (u._id || u.id) === (user._id || user.id) ? { ...u, isActive: !u.isActive } : u));
    } catch { alert('Erro ao atualizar status.'); }
  };

  const loadAds = async () => {
    setLoadingAds(true);
    try { setAdsList(await api.getAds()); }
    catch { setAdsList([]); }
    finally { setLoadingAds(false); }
  };

  const loadSettings = async () => {
    setLoadingSettings(true);
    try {
      const list = await api.getAdminSettings();
      const map: Record<string, string> = {};
      list.forEach((s: any) => { map[s.key] = s.value; });
      setSettingsForm(prev => ({ ...prev, ...map }));
    } catch {
      // silently ignore
    } finally {
      setLoadingSettings(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    setSettingsMsg('');
    try {
      await Promise.all([
        api.updateSetting('adsense_client_id',    settingsForm.adsense_client_id,    'AdSense Publisher ID'),
        api.updateSetting('adsense_slot_id',       settingsForm.adsense_slot_id,       'AdSense Slot ID'),
        api.updateSetting('platform_tagline',      settingsForm.platform_tagline,      'Tagline da plataforma'),
        api.updateSetting('bunny_cdn_base',        settingsForm.bunny_cdn_base,        'Bunny CDN Base URL'),
        api.updateSetting('premium_price_display', settingsForm.premium_price_display, 'Preço Premium (exibição)'),
        api.updateSetting('premium_cpm_rate',      settingsForm.premium_cpm_rate,      'CPM Rate (R$)'),
        api.updateSetting('ad_skip_seconds',       settingsForm.ad_skip_seconds,       'Segundos para pular anúncio'),
        api.updateSetting('ad_frequency_feed',     settingsForm.ad_frequency_feed,     'Frequência de anúncio no feed'),
        api.updateSetting('ad_frequency_webtoon',  settingsForm.ad_frequency_webtoon,  'Frequência de anúncio no webtoon'),
        api.updateSetting('limite_paineis_episodio', settingsForm.limite_paineis_episodio, 'Limite de painéis por episódio'),
        api.updateSetting('limite_mb_episodio', settingsForm.limite_mb_episodio, 'Limite de MB por episódio'),
        api.updateSetting('limite_mb_video', settingsForm.limite_mb_video, 'Limite de MB do vídeo do autor'),
      ]);
      setSettingsMsg('Configurações salvas!');
      agendar('configuracoes', () => setSettingsMsg(''), 3000);
    } catch {
      setSettingsMsg('Erro ao salvar configurações.');
    } finally {
      setSavingSettings(false);
    }
  };

  useEffect(() => {
    if (currentSubView === ViewMode.ADMIN_ADS) loadAds();
    if (currentSubView === ViewMode.ADMIN_SETTINGS) loadSettings();
  }, [currentSubView]);

  const openNewAd = () => {
    cancelar('anuncio');
    setEditingAd(null);
    setAdForm({ title: '', image_url: '', video_url: '', video_id: null, link_url: '', destino: null, advertiser: '', tipo: 'terceiro', formato: '', startsAt: '', endsAt: '' });
    setSeletorDeObraAberto(false);
    videoSalvoDoAnuncio.current = null;
    setVideoDoAnuncioOcupado(false);
    setAdMsg('');
    setShowAdModal(true);
  };

  const openEditAd = (ad: any) => {
    cancelar('anuncio');
    setEditingAd(ad);
    setAdForm({
      title: ad.title, image_url: ad.image_url ?? '', video_url: ad.video_url ?? '', video_id: ad.video_id ?? null, link_url: ad.link_url ?? '',
      destino: destinoDoAnuncioSalvo(ad),
      advertiser: ad.advertiser ?? '',
      tipo: ad.tipo === 'promocao' ? 'promocao' : 'terceiro',
      // Antigo ainda sem formato: com vídeo só pode ser tela cheia; sem vídeo, o admin escolhe.
      formato: ad.formato || (ad.video_id || ad.video_url ? 'tela_cheia' : ''),
      startsAt: ad.startsAt ? ad.startsAt.slice(0, 10) : '',
      endsAt: ad.endsAt ? ad.endsAt.slice(0, 10) : ''
    });
    videoSalvoDoAnuncio.current = ad.video_id ?? null;
    setVideoDoAnuncioOcupado(false);
    setSeletorDeObraAberto(false);
    setAdMsg('');
    setShowAdModal(true);
  };

  // Fechar sem salvar: o vídeo enviado neste cadastro e não salvo sai do Bunny.
  const fecharModalAnuncio = () => {
    const enviado = adForm.video_id;
    if (enviado && enviado !== videoSalvoDoAnuncio.current) api.descartarVideoAnuncio(enviado).catch(() => {});
    setShowAdModal(false);
  };

  const aoMudarVideoDoAnuncio = ({ videoId, ocupado }: MudancaDoVideo) => {
    setVideoDoAnuncioOcupado(ocupado);
    // O endereço antigo digitado fica no formulário até salvar: se o vídeo
    // novo falhar ou sair, o anúncio volta a ele (ao salvar com vídeo, o
    // servidor tira o endereço).
    // Vídeo só toca na tela cheia: enviar um já escolhe o formato.
    setAdForm(f => ({ ...f, video_id: videoId, formato: f.formato || (videoId ? 'tela_cheia' : '') }));
  };

  // O banner não tem vídeo: o enviado aqui e não salvo sai do Bunny, e o que o
  // anúncio tinha salvo só sai ao salvar (voltar para Tela Cheia o devolve).
  const aoMudarFormato = (formato: LugarDoAnuncio) => {
    if (formato === adForm.formato) return;
    if (formato === 'banner') {
      const enviado = adForm.video_id;
      if (enviado && enviado !== videoSalvoDoAnuncio.current) api.descartarVideoAnuncio(enviado).catch(() => {});
      setVideoDoAnuncioOcupado(false);
      setAdForm(f => ({ ...f, formato, video_id: null }));
    } else if (adForm.formato === 'banner') {
      setAdForm(f => ({ ...f, formato, video_id: videoSalvoDoAnuncio.current }));
    } else {
      setAdForm(f => ({ ...f, formato }));
    }
  };

  const handleAdImageUpload = async (file: File) => {
    setUploadingAdImage(true);
    try {
      const url = await api.uploadImageToBunny(file);
      setAdForm(f => ({ ...f, image_url: url }));
    } catch {
      alert('Erro ao fazer upload da imagem do anúncio.');
    } finally {
      setUploadingAdImage(false);
    }
  };

  const handleSaveAd = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingAd(true);
    setAdMsg('');
    try {
      // Com vídeo enviado, o endereço antigo não vai (o vídeo o substitui).
      // O banner não leva vídeo nenhum.
      if (!adForm.formato) return;
      const semEndereco = adForm.video_id || adForm.formato === 'banner';
      // Projeto 805968: obra ou capítulo vai como ID; com obra, o link de fora vai vazio.
      const { destino, ...resto } = adForm;
      const payload = {
        ...resto, formato: adForm.formato, video_url: semEndereco ? '' : adForm.video_url,
        link_url: destino ? '' : adForm.link_url,
        obra_id: destino ? destino.obraId : null,
        capitulo_id: destino ? destino.capituloId : null,
        startsAt: adForm.startsAt || undefined, endsAt: adForm.endsAt || undefined,
      };
      if (editingAd) {
        const updated = await api.updateAd(editingAd._id || editingAd.id, payload);
        setAdsList(prev => prev.map(a => (a._id || a.id) === (editingAd._id || editingAd.id) ? updated : a));
      } else {
        const created = await api.createAd(payload);
        setAdsList(prev => [created, ...prev]);
      }
      videoSalvoDoAnuncio.current = adForm.video_id;
      // Com vídeo, a lista volta do servidor com o estado dele (convertendo, pronto).
      if (adForm.video_id || adForm.destino) api.getAds().then(lista => { if (Array.isArray(lista)) setAdsList(lista); }).catch(() => {});
      setAdMsg(editingAd ? 'Anúncio atualizado!' : 'Anúncio criado!');
      agendar('anuncio', () => { setAdMsg(''); setShowAdModal(false); }, 1200);
    } catch (err: any) {
      // Garantia A5: o motivo da recusa aparece (antes era sempre a mesma frase).
      setAdMsg(err?.message ? `Erro ao salvar anúncio: ${err.message}` : 'Erro ao salvar anúncio.');
    } finally {
      setSavingAd(false);
    }
  };

  const handleDeleteAd = async (id: string) => {
    if (!confirm('Excluir este anúncio?')) return;
    try {
      await api.deleteAd(id);
      setAdsList(prev => prev.filter(a => (a._id || a.id) !== id));
    } catch { alert('Erro ao excluir.'); }
  };

  const handleToggleAd = async (ad: any) => {
    const id = ad._id || ad.id;
    try {
      const updated = await api.updateAd(id, { isActive: !ad.isActive });
      // O estado do vídeo vem só na lista (GET /api/admin/ads): fica o que já estava.
      // O rótulo do destino (obra e capítulo) também: sem ele a edição perdia o capítulo.
      setAdsList(prev => prev.map(a => (a._id || a.id) === id ? { ...updated, video: a.video, destino_rotulo: updated?.destino_rotulo ?? a.destino_rotulo } : a));
    } catch { alert('Erro ao atualizar status.'); }
  };

  const handleSaveEpThumb = async () => {
    if (!epThumbModal) return;
    const url = epThumbModal.url.trim();
    if (url && !isValidUrl(url)) { alert('URL inválida. Use http:// ou https://'); return; }
    setSavingEpThumb(true);
    try {
      const epId = epThumbModal.ep._id || epThumbModal.ep.id;
      const updated = await api.updateEpisode(epId, { thumbnail: url });
      setEpisodes(prev => prev.map(e => (e._id || e.id) === epId ? { ...e, thumbnail: updated.thumbnail } : e));
      setEpThumbModal(null);
    } catch { alert('Erro ao salvar thumbnail.'); }
    finally { setSavingEpThumb(false); }
  };

  const handleEpThumbFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !epThumbModal) return;
    setSavingEpThumb(true);
    try {
      const epId = epThumbModal.ep._id || epThumbModal.ep.id;
      const epSlug = selectedSeries?.title?.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      const url = await api.uploadImageToBunny(file, epSlug);
      const updated = await api.updateEpisode(epId, { thumbnail: url });
      setEpisodes(prev => prev.map(ep => (ep._id || ep.id) === epId ? { ...ep, thumbnail: updated.thumbnail } : ep));
      setEpThumbModal(null);
    } catch { alert('Erro ao fazer upload da imagem.'); }
    finally { setSavingEpThumb(false); e.target.value = ''; }
  };

  const handleThumbnailClick = (id: string) => {
    setUploadTargetId(id);
    fileInputRef.current?.click();
  };

  const handleDeleteThumbnail = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (!confirm('Remover capa desta série?')) return;
    try {
      await api.clearSeriesThumbnail(id);
      setContentList(prev => prev.map(s => (s._id || s.id) === id ? { ...s, cover_image: '' } : s));
    } catch {
      alert('Erro ao remover capa.');
    }
  };

  const handleThumbnailFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !uploadTargetId) return;
    setUploadingId(uploadTargetId);
    try {
      const targetSeries = contentList.find(s => (s._id || s.id) === uploadTargetId);
      const slug = targetSeries?.title?.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      const url = await api.uploadSeriesThumbnail(uploadTargetId, file, slug);
      setContentList(prev => prev.map(s => (s._id || s.id) === uploadTargetId ? { ...s, cover_image: url } : s));
    } catch {
      alert('Erro ao fazer upload da imagem.');
    } finally {
      setUploadingId(null);
      setUploadTargetId(null);
      e.target.value = '';
    }
  };

  const handleCreateSeries = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newSeries.cover_image && !isValidUrl(newSeries.cover_image)) {
      setCreateMsg('URL da capa inválida. Use http:// ou https://'); return;
    }
    setCreating(true);
    setCreateMsg('');
    try {
      // channelId vazio ("Sem canal") não pode ir como string vazia (cast de ObjectId)
      const created = await api.createSeries({
        ...newSeries,
        channelId: newSeries.channelId || undefined,
        content_rating: newSeries.content_rating || null,
        isPublished: true,
      });
      if (coverFile) {
        const id = created._id || created.id;
        try {
          const createSlug = newSeries.title?.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
          const url = await api.uploadSeriesThumbnail(id, coverFile, createSlug);
          created.cover_image = url;
        } catch { /* não crítico */ }
      }
      setContentList(prev => [created, ...prev]);
      setNewSeries({ title: '', genre: '', description: '', cover_image: '', content_type: 'hqcine', isPremium: false, channelId: '', releaseDay: null, tags: [], content_rating: '' });
      setCoverFile(null);
      setCreateMsg('Série criada com sucesso!');
      // Dívida T6 (2): série nasce sem content_rating (o admin publica direto,
      // fail-safe do filtro parental) — refetch do badge "N não classificadas".
      refetchAprovacoesBadges();
      agendar('criarSerie', () => { setCreateMsg(''); setShowCreateModal(false); }, 1500);
    } catch (e: any) {
      setCreateMsg(`Erro: ${e?.message || 'Erro ao criar série.'}`);
    } finally {
      setCreating(false);
    }
  };

  const handleCreateEpisode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newEpisode.thumbnail && !isValidUrl(newEpisode.thumbnail)) {
      setEpisodeMsg('URL da thumbnail inválida. Use http:// ou https://'); return;
    }
    if (newEpisode.video_url && !isValidUrl(newEpisode.video_url)) {
      setEpisodeMsg('URL do vídeo inválida. Use http:// ou https://'); return;
    }
    setCreatingEpisode(true);
    setEpisodeMsg('');
    try {
      const seriesId = selectedSeries._id || selectedSeries.id;
      const payload: any = {
        seriesId,
        episode_number: newEpisode.episode_number,
        title: newEpisode.title,
        description: newEpisode.description,
        thumbnail: newEpisode.thumbnail,
        isPremium: newEpisode.isPremium,
        status: 'published'
      };
      if (newEpisode.bunnyVideoId) payload.bunnyVideoId = newEpisode.bunnyVideoId;
      if (newEpisode.video_url) payload.video_url = newEpisode.video_url;

      const created = await api.createEpisode(payload);
      setEpisodes(prev => [...prev, created]);
      setNewEpisode({ episode_number: episodes.length + 2, title: '', description: '', thumbnail: '', video_url: '', bunnyVideoId: '', isPremium: false });
      setEpisodeMsg('Episódio criado com sucesso!');
      agendar('criarEpisodio', () => { setEpisodeMsg(''); setShowEpisodeModal(false); }, 1500);
    } catch (e) {
      setEpisodeMsg('Erro ao criar episódio.');
    } finally {
      setCreatingEpisode(false);
    }
  };

  return (
    // h-full (e não h-screen): o admin é renderizado dentro de <main flex-1>, que já
    // exclui a barra de navegação inferior (h-28). Com h-screen (100vh) os ~7rem de
    // baixo ficavam escondidos atrás da barra, cortando os botões de idioma dos painéis.
    //
    // Celular (abaixo de md = 768 px): o menu lateral de 256 px deixava 104 px para o
    // painel (a Fila de Aprovação ficava com 0 px de largura). Lá o menu vira uma faixa no
    // topo, com os rótulos rolando para o lado; do tablet para cima segue a lateral de sempre.
    // tests/frontend/adminCelular.test.tsx pina estas classes (jsdom não mede tela).
    <div className="flex flex-col md:flex-row h-full bg-[var(--bg-color)] text-[var(--text-color)] font-inter">
      {/* Menu: faixa no celular, lateral do tablet para cima. A busca flutuante do App fica
          no canto de cima, à direita (top-4 right-4): a linha do logo deixa esse canto livre
          (pr-16) e a faixa dos rótulos, com o Sair no fim, fica abaixo dela. */}
      <aside className="bg-[var(--card-bg)] border-b md:border-b-0 md:border-r border-[var(--border-color)] flex flex-col p-3 pt-[max(env(safe-area-inset-top,0px),0.75rem)] shrink-0 md:w-64 md:p-6">
        <div className="flex items-center gap-3 mb-3 pl-2 pr-16 md:mb-12 md:px-2">
          <div className="w-10 h-10 rounded-xl overflow-hidden shrink-0">
            <svg width="40" height="40" viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg">
              <rect width="1024" height="1024" fill="#000000" rx="180" />
              <rect x="128" y="128" width="768" height="768" rx="180" fill="none" stroke="#FFFFFF" strokeWidth="12" />
              <path d="M360 300 H440 V620 H760 V700 H360 Z" fill="#FFFFFF" />
              <g stroke="#000000" strokeWidth="6" strokeLinecap="round">
                <line x1="360" y1="340" x2="400" y2="340" /><line x1="360" y1="420" x2="400" y2="420" />
                <line x1="360" y1="500" x2="400" y2="500" /><line x1="360" y1="580" x2="400" y2="580" />
                <line x1="360" y1="380" x2="385" y2="380" /><line x1="360" y1="460" x2="385" y2="460" />
                <line x1="360" y1="540" x2="385" y2="540" />
                <line x1="420" y1="700" x2="420" y2="660" /><line x1="520" y1="700" x2="520" y2="660" />
                <line x1="620" y1="700" x2="620" y2="660" /><line x1="720" y1="700" x2="720" y2="660" />
                <line x1="470" y1="700" x2="470" y2="675" /><line x1="570" y1="700" x2="570" y2="675" />
                <line x1="670" y1="700" x2="670" y2="675" />
              </g>
            </svg>
          </div>
          <h1 className="text-lg font-black tracking-tighter">Lorflux Studio</h1>
        </div>

        <div className="flex items-center gap-2 overflow-x-auto scrollbar-hide md:flex-1 md:flex-col md:items-stretch md:gap-0 md:overflow-visible">
        <nav className="flex gap-2 md:flex-1 md:block md:space-y-2">
          <SidebarLink active={currentSubView === ViewMode.ADMIN_DASHBOARD} onClick={() => setSubView(ViewMode.ADMIN_DASHBOARD)} icon={<LayoutDashboard size={18} />} label="Dashboard" />
          <SidebarLink active={currentSubView === ViewMode.ADMIN_CONTENT} onClick={() => { setSelectedSeries(null); setSelectedEpisode(null); setSubView(ViewMode.ADMIN_CONTENT); }} icon={<Layers size={18} />} label="Gerenciar Conteúdo" />
          <SidebarLink active={currentSubView === ViewMode.ADMIN_ADS} onClick={() => setSubView(ViewMode.ADMIN_ADS)} icon={<Megaphone size={18} />} label="Anúncios" />
          <SidebarLink active={currentSubView === ViewMode.ADMIN_ROYALTIES} onClick={() => setSubView(ViewMode.ADMIN_ROYALTIES)} icon={<Coins size={18} />} label="Royalties" />
          <SidebarLink active={currentSubView === ViewMode.ADMIN_APROVACOES} onClick={() => setSubView(ViewMode.ADMIN_APROVACOES)} icon={<ClipboardCheck size={18} />} label="Aprovações" badge={aprovacoesCount} />
          <SidebarLink
            active={currentSubView === ViewMode.ADMIN_CURADORIA}
            onClick={() => setSubView(ViewMode.ADMIN_CURADORIA)}
            icon={<ShieldAlert size={18} />}
            label="Curadoria"
            badge={curadoriaCount}
            badgeDestaque={curadoriaGraves > 0}
            badgeTitle={curadoriaCount ? `${curadoriaCount} caso(s) aberto(s) · ${curadoriaGraves} grave(s)` : undefined}
          />
          <SidebarLink active={currentSubView === ViewMode.ADMIN_CANAIS} onClick={() => setSubView(ViewMode.ADMIN_CANAIS)} icon={<Users size={18} />} label="Canais" />
          <SidebarLink active={currentSubView === ViewMode.ADMIN_COLECOES} onClick={() => setSubView(ViewMode.ADMIN_COLECOES)} icon={<Layers size={18} />} label="Coleções" />
          <SidebarLink active={currentSubView === ViewMode.ADMIN_SETTINGS} onClick={() => setSubView(ViewMode.ADMIN_SETTINGS)} icon={<Settings size={18} />} label="Configurações" />
          <SidebarLink active={currentSubView === ViewMode.ADMIN_USERS} onClick={() => setSubView(ViewMode.ADMIN_USERS)} icon={<Users size={18} />} label="Usuários" />
          <SidebarLink active={currentSubView === ViewMode.ADMIN_PAYMENTS} onClick={() => setSubView(ViewMode.ADMIN_PAYMENTS)} icon={<DollarSign size={18} />} label="Assinantes" />
        </nav>

        <button onClick={onLogout} className="shrink-0 md:mt-auto flex items-center gap-2 md:gap-3 p-3 md:p-4 rounded-2xl text-zinc-500 hover:text-rose-500 font-bold text-sm transition-all">
          <LogOut size={18} /> Sair
        </button>
        </div>
      </aside>

      {/* Main */}
      <main className="flex-1 overflow-y-auto p-4 md:p-12 scrollbar-hide">

        {/* DASHBOARD */}
        {currentSubView === ViewMode.ADMIN_DASHBOARD && (
          <div className="animate-apple">
            <h2 className="text-2xl sm:text-4xl font-black tracking-tighter mb-8 sm:mb-12">Visão Geral</h2>
            {loading ? (
              <div className="flex items-center justify-center h-40"><div className="w-8 h-8 border-4 border-rose-500/20 border-t-rose-500 rounded-full animate-spin" /></div>
            ) : stats ? (
              <>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 mb-12">
                  <StatCard label="Usuários Ativos" value={stats.totalUsers ?? 0} icon={<Users size={20} />} />
                  <StatCard label="Assinantes Premium" value={stats.premiumUsers ?? 0} icon={<DollarSign size={20} />} />
                  <StatCard label="Conteúdos Publicados" value={stats.totalContent ?? 0} icon={<Film size={20} />} />
                  <StatCard label="Receita Estimada" value={`R$ ${(stats.estimatedMonthlyRevenue ?? 0).toFixed(2)}`} icon={<DollarSign size={20} />} />
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                  <StatCard label="Séries" value={stats.totalSeries ?? 0} icon={<Layers size={20} />} />
                  <StatCard label="Episódios" value={stats.totalEpisodes ?? 0} icon={<Film size={20} />} />
                  <StatCard label="Anúncios Ativos" value={stats.activeAds ?? 0} icon={<Layers size={20} />} />
                </div>
              </>
            ) : (
              <p className="text-zinc-600 text-sm">Erro ao carregar estatísticas.</p>
            )}
          </div>
        )}

        {/* CONTEÚDO — Lista de Séries */}
        {currentSubView === ViewMode.ADMIN_CONTENT && !selectedSeries && (
          <div className="max-w-4xl animate-apple">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-8 md:flex-nowrap md:gap-0">
              <div className="flex items-center gap-3">
                <h2 className="text-2xl sm:text-4xl font-black tracking-tighter">Gerenciar Séries</h2>
                {naoClassificadasCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setSubView(ViewMode.ADMIN_CONTENT)}
                    className="text-[10px] font-black uppercase tracking-widest px-3 py-1.5 rounded-full bg-amber-500/15 text-amber-500 hover:bg-amber-500/25 transition-colors"
                  >
                    {naoClassificadasCount} não classificada{naoClassificadasCount > 1 ? 's' : ''}
                  </button>
                )}
              </div>
              <button
                onClick={() => {
                  cancelar('criarSerie');
                  setCreateMsg('');
                  setShowCreateModal(true);
                  // Canais para o vínculo de royalties (Fase 3)
                  api.listChannels().then(setChannels).catch(() => setChannels([]));
                }}
                className="flex items-center gap-2 px-6 py-3 bg-rose-600 rounded-2xl text-sm font-black uppercase tracking-widest hover:bg-rose-500 transition-all"
              >
                <Plus size={16} /> Nova Série
              </button>
            </div>

            {loading ? (
              <div className="flex items-center justify-center h-40"><div className="w-8 h-8 border-4 border-rose-500/20 border-t-rose-500 rounded-full animate-spin" /></div>
            ) : (
              <div className="bg-[var(--card-bg)] rounded-[2.5rem] border border-[var(--border-color)] overflow-hidden">
                {contentList.length === 0 ? (
                  <div className="p-16 text-center">
                    <p className="text-zinc-600 text-xs font-black uppercase tracking-widest">Nenhuma série cadastrada</p>
                    <p className="text-zinc-700 text-xs mt-2">Clique em "Nova Série" para começar</p>
                  </div>
                ) : (
                  <div className="divide-y divide-white/5">
                    {contentList.map((item, idx) => {
                      const id = item._id || item.id;
                      return (
                        <div key={id} className="flex flex-wrap items-center gap-3 p-4 hover:bg-white/5 transition-all sm:flex-nowrap sm:gap-6 sm:p-6">
                          <div className="relative shrink-0">
                            <button
                              onClick={() => handleThumbnailClick(id)}
                              className="w-12 h-20 bg-zinc-800 rounded-lg overflow-hidden border border-[var(--border-color)] relative group cursor-pointer block"
                              title="Clique para trocar a capa"
                            >
                              <ImageWithFallback src={item.cover_image} className="w-full h-full object-cover" alt={item.title} />
                              <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-all flex items-center justify-center">
                                {uploadingId === id
                                  ? <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                                  : <Camera size={14} className="text-white" />
                                }
                              </div>
                            </button>
                            {item.cover_image && (
                              <button
                                onClick={(e) => handleDeleteThumbnail(e, id)}
                                className="absolute -top-1.5 -right-1.5 w-5 h-5 bg-rose-600 rounded-full flex items-center justify-center border-2 border-[var(--card-bg)] hover:bg-rose-500 transition-all"
                                title="Remover capa"
                              >
                                <X size={10} className="text-white" />
                              </button>
                            )}
                          </div>
                          <div className="flex-1 min-w-0">
                            <h4 className="font-bold text-sm mb-1 truncate">{item.title}</h4>
                            <div className="flex gap-3 flex-wrap">
                              <span className="text-[9px] font-black text-rose-500 uppercase tracking-widest">{NOME_ABA[item.content_type] || item.content_type}</span>
                              <span className="text-[9px] font-black text-zinc-600 uppercase tracking-widest">#{idx + 1}</span>
                              {item.isPremium && <span className="text-[9px] font-black text-amber-500 uppercase tracking-widest">PREMIUM</span>}
                              {/* Dívida T6 (2), Fase 5 Bloco 2 Task 8: indicador nas séries PUBLICADAS
                                  sem content_rating (null OU campo ausente do acervo pré-B2) — pra o
                                  Master achar QUAIS obras faltam classificar, não só o total do badge
                                  do cabeçalho. Draft não conta — ainda não foi ao ar. */}
                              {item.isPublished && !item.content_rating && (
                                <span className="text-[9px] font-black text-amber-500 uppercase tracking-widest">Sem classificação</span>
                              )}
                            </div>
                            <div className="flex gap-4 mt-2">
                              <span className="flex items-center gap-1 text-[10px] text-zinc-500"><Eye size={11} />{item.totalViews ?? 0}</span>
                              <span className="flex items-center gap-1 text-[10px] text-emerald-500"><ThumbsUp size={11} />{item.totalLikes ?? 0}</span>
                              <span className="flex items-center gap-1 text-[10px] text-rose-500"><ThumbsDown size={11} />{item.totalDislikes ?? 0}</span>
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0 w-full sm:w-auto">
                            <button onClick={() => openEditSeries(item)} className="p-2 bg-white/5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 transition-all" title="Editar título, gênero e descrição"><Pencil size={16} /></button>
                            <button onClick={() => setMidiaIdioma({ alvo: 'obra', item })} className="p-2 bg-white/5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 transition-all" title="Capas por idioma"><Languages size={16} /></button>
                            <button onClick={() => handleSelectSeries(item)} className="p-2 bg-white/5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 transition-all" title="Gerenciar episódios"><List size={16} /></button>
                            <button onClick={() => handleReorder(id, 'up')} className="p-2 bg-white/5 rounded-lg text-zinc-500 hover:text-white"><ArrowUp size={16} /></button>
                            <button onClick={() => handleReorder(id, 'down')} className="p-2 bg-white/5 rounded-lg text-zinc-500 hover:text-white"><ArrowDown size={16} /></button>
                            <button onClick={() => handleDelete(id)} className="p-2 bg-rose-600/10 rounded-lg text-rose-500 hover:bg-rose-600 hover:text-white transition-all"><Trash2 size={16} /></button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* EPISÓDIOS — Lista de episódios da série selecionada */}
        {currentSubView === ViewMode.ADMIN_CONTENT && selectedSeries && !selectedEpisode && (
          <div className="max-w-4xl animate-apple">
            <div className="flex items-center gap-4 mb-2">
              <button onClick={() => { setSelectedSeries(null); setSelectedEpisode(null); }} className="p-2 bg-white/5 rounded-xl text-zinc-400 hover:text-white transition-all">
                <ChevronLeft size={20} />
              </button>
              <div>
                <p className="text-[10px] font-black text-zinc-600 uppercase tracking-widest">Episódios de</p>
                <h2 className="text-3xl font-black tracking-tighter">{selectedSeries.title}</h2>
              </div>
            </div>
            <div className="flex items-center justify-between mb-8 mt-6">
              <span className="text-xs font-bold text-zinc-500">{episodes.length} episódio{episodes.length !== 1 ? 's' : ''}</span>
              <button
                onClick={() => { cancelar('criarEpisodio'); setEpisodeMsg(''); setShowEpisodeModal(true); }}
                className="flex items-center gap-2 px-6 py-3 bg-rose-600 rounded-2xl text-sm font-black uppercase tracking-widest hover:bg-rose-500 transition-all"
              >
                <Plus size={16} /> Novo Episódio
              </button>
            </div>

            {loadingEpisodes ? (
              <div className="flex items-center justify-center h-40"><div className="w-8 h-8 border-4 border-rose-500/20 border-t-rose-500 rounded-full animate-spin" /></div>
            ) : (
              <div className="bg-[var(--card-bg)] rounded-[2.5rem] border border-[var(--border-color)] overflow-hidden">
                {episodes.length === 0 ? (
                  <div className="p-16 text-center">
                    <p className="text-zinc-600 text-xs font-black uppercase tracking-widest">Nenhum episódio cadastrado</p>
                    <p className="text-zinc-700 text-xs mt-2">Clique em "Novo Episódio" para adicionar</p>
                  </div>
                ) : (
                  <div className="divide-y divide-white/5">
                    {episodes.map((ep) => {
                      const epId = ep._id || ep.id;
                      return (
                        <div
                          key={epId}
                          className={`flex flex-wrap items-center gap-3 p-4 transition-all relative sm:flex-nowrap sm:gap-6 sm:p-6 ${dragOverEpId === epId ? 'bg-sky-600/10 ring-2 ring-sky-500 ring-inset rounded-2xl' : 'hover:bg-white/5'}`}
                          onDragOver={e => { e.preventDefault(); if (e.dataTransfer.types.includes('Files')) setDragOverEpId(epId); }}
                          onDragLeave={() => setDragOverEpId(null)}
                          onDrop={e => { e.preventDefault(); const file = e.dataTransfer.files[0]; if (file) handleEpVideoDrop(ep, file); }}
                        >
                          {dragOverEpId === epId && (
                            <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-10">
                              <span className="text-sky-400 font-black text-xs uppercase tracking-widest bg-[var(--bg-color)] px-4 py-2 rounded-xl border border-sky-500/40">Soltar para enviar ao Bunny</span>
                            </div>
                          )}
                          <button
                            onClick={() => setEpThumbModal({ ep, url: ep.thumbnail || '' })}
                            className="w-16 h-10 bg-zinc-800 rounded-lg overflow-hidden shrink-0 border border-[var(--border-color)] relative group cursor-pointer"
                            title="Clique para trocar a thumbnail"
                          >
                            <ImageWithFallback src={ep.thumbnail} className="w-full h-full object-cover" alt={ep.title} />
                            <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-all flex items-center justify-center">
                              <Camera size={12} className="text-white" />
                            </div>
                          </button>
                          <div className="flex-1 min-w-0">
                            <h4 className="font-bold text-sm mb-1 truncate">
                              <span className="text-zinc-500 mr-2">Ep.{ep.episode_number}</span>{ep.title}
                            </h4>
                            <div className="flex gap-3 flex-wrap">
                              {ep.bunnyVideoId && <span className="text-[9px] font-black text-sky-400 uppercase tracking-widest">BUNNY</span>}
                              {ep.video_url && !ep.bunnyVideoId && <span className="text-[9px] font-black text-emerald-400 uppercase tracking-widest">URL</span>}
                              {ep.isPremium && <span className="text-[9px] font-black text-amber-500 uppercase tracking-widest">PREMIUM</span>}
                              {ep.bunnyVideoId && ep.status !== 'published' ? (
                                <button
                                  onClick={() => handleCheckVideoStatus(ep)}
                                  disabled={checkingStatusId === epId}
                                  className="text-[9px] font-black uppercase tracking-widest text-amber-400 hover:text-emerald-400 transition-colors disabled:opacity-50 flex items-center gap-1"
                                  title="Clique para verificar status no Bunny"
                                >
                                  {checkingStatusId === epId ? '...' : `↻ ${ep.status ?? 'draft'}`}
                                </button>
                              ) : (
                                <span className={`text-[9px] font-black uppercase tracking-widest ${ep.status === 'published' ? 'text-emerald-500' : 'text-amber-400'}`}>{ep.status ?? 'draft'}</span>
                              )}
                            </div>
                            {ep.description && <p className="text-zinc-600 text-[11px] mt-1 truncate">{ep.description}</p>}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 shrink-0 w-full sm:w-auto sm:flex-nowrap">
                            <span className="flex items-center gap-1 text-[10px] text-zinc-600"><Eye size={11} />{ep.views ?? 0}</span>
                            {selectedSeries?.content_type !== 'hiqua' && (
                              <button
                                onClick={() => { setVideoUploadTargetEp(ep); videoFileInputRef.current?.click(); }}
                                disabled={uploadingVideoId === epId}
                                className="p-2 bg-white/5 rounded-lg text-zinc-400 hover:text-sky-400 hover:bg-sky-600/20 transition-all disabled:opacity-50"
                                title={ep.bunnyVideoId ? 'Substituir vídeo no Bunny' : 'Fazer upload de vídeo para Bunny'}
                              >
                                {uploadingVideoId === epId
                                  ? <div className="w-4 h-4 border-2 border-sky-500/30 border-t-sky-500 rounded-full animate-spin" />
                                  : <Film size={15} />
                                }
                              </button>
                            )}
                            {ep.bunnyVideoId && (
                              <button
                                onClick={() => { setAudioLabelModal({ ep }); setAudioLabelsForm(ep.hlsAudioLabels?.length ? [...ep.hlsAudioLabels] : ['', '', '', '']); }}
                                className={`p-2 rounded-lg transition-all ${ep.hlsAudioLabels?.some((l: string) => l) ? 'bg-violet-600/20 text-violet-400 hover:bg-violet-600/30' : 'bg-white/5 text-zinc-400 hover:text-violet-400 hover:bg-violet-600/20'}`}
                                title="Renomear faixas de áudio"
                              >
                                <Music size={15} />
                              </button>
                            )}
                            <button
                              onClick={() => setMidiaIdioma({ alvo: 'episodio', item: ep })}
                              className={`p-2 rounded-lg transition-all ${(ep.subtitles?.length || Object.values(ep.thumbnailByLang || {}).some(Boolean)) ? 'bg-violet-600/20 text-violet-400 hover:bg-violet-600/30' : 'bg-white/5 text-zinc-400 hover:text-violet-400 hover:bg-violet-600/20'}`}
                              title={selectedSeries?.content_type === 'hiqua' ? 'Capas por idioma' : 'Legendas e capas por idioma'}
                            >
                              <Languages size={15} />
                            </button>
                            {selectedSeries?.content_type === 'hiqua' && (
                              <button onClick={() => handleOpenPanels(ep)} className="p-2 bg-white/5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 transition-all" title="Gerenciar painéis"><BookOpen size={15} /></button>
                            )}
                            <button onClick={() => openEditEpisode(ep)} className="p-2 bg-white/5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 transition-all" title="Editar título e descrição"><Pencil size={15} /></button>
                            <button onClick={() => handleDeleteEpisode(epId)} className="p-2 bg-rose-600/10 rounded-lg text-rose-500 hover:bg-rose-600 hover:text-white transition-all"><Trash2 size={16} /></button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
        {/* PAINÉIS — Webtoon Hi-Qua */}
        {currentSubView === ViewMode.ADMIN_CONTENT && selectedSeries && selectedEpisode && (
          <div className="max-w-4xl animate-apple">
            <div className="flex items-center gap-4 mb-6">
              <button onClick={() => setSelectedEpisode(null)} className="p-2 bg-white/5 rounded-xl text-zinc-400 hover:text-white transition-all">
                <ChevronLeft size={20} />
              </button>
              <div>
                <p className="text-[10px] font-black text-zinc-600 uppercase tracking-widest">Painéis de</p>
                <h2 className="text-3xl font-black tracking-tighter truncate">{selectedEpisode.title}</h2>
              </div>
            </div>

            {/* Pasta inteira do episódio (frente A): conferência e envio em partes */}
            <div className="mb-4">
              <button
                type="button"
                onClick={() => setEnvioPastaAberto(true)}
                className="px-4 py-2 rounded-xl bg-rose-600 text-white text-[11px] font-black uppercase tracking-widest"
              >
                Enviar pasta do episódio
              </button>
            </div>
            {envioPastaAberto && (
              <EnvioPastaEpisodio
                episode={{ _id: selectedEpisode._id || selectedEpisode.id, title: selectedEpisode.title, panels: panelsList }}
                onFechar={() => setEnvioPastaAberto(false)}
                onConcluido={(atualizado: any) => {
                  if (!atualizado) return;
                  setPanelsList(atualizado.panels ?? []);
                  setSelectedEpisode((prev: any) => ({ ...prev, ...atualizado }));
                }}
              />
            )}

            {/* Adicionar painéis — Batch Upload */}
            <div className="space-y-3 mb-6">

              {/* Seletor de idioma dos painéis */}
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[10px] font-black text-zinc-500 uppercase tracking-widest shrink-0">Idioma:</span>
                {([
                  { value: 'original', label: 'Original (Base)' },
                  { value: 'pt', label: 'PORT-BR' },
                  { value: 'en', label: 'EN' },
                  { value: 'es', label: 'ES' },
                  { value: 'zh', label: 'ZH' },
                ] as const).map(opt => (
                  <button
                    key={opt.value}
                    onClick={() => setBatchLanguage(opt.value)}
                    className={`px-3 py-1.5 rounded-xl text-[11px] font-black uppercase tracking-widest transition-all ${batchLanguage === opt.value ? (opt.value === 'original' ? 'bg-sky-600 text-white' : 'bg-rose-600 text-white') : 'bg-white/5 text-zinc-500 hover:bg-white/10'}`}
                  >
                    {opt.label}
                  </button>
                ))}
                {batchLanguage !== 'original' && (
                  <span className="text-[10px] text-amber-400 font-bold">
                    Camada {batchLanguage.toUpperCase()} a partir do painel #{primeiroPainelSemCamada(batchLanguage) + 1}, na ordem enviada ({panelsList.length - primeiroPainelSemCamada(batchLanguage)} painel(is) sem essa camada)
                  </span>
                )}
              </div>

              {/* Zona drag-and-drop */}
              <div
                onClick={() => batchInputRef.current?.click()}
                onDragOver={e => { e.preventDefault(); setBatchDragOver(true); }}
                onDragLeave={() => setBatchDragOver(false)}
                onDrop={e => { e.preventDefault(); setBatchDragOver(false); handleBatchFilesSelect(e.dataTransfer.files); }}
                className={`flex flex-col items-center justify-center gap-2 w-full py-8 rounded-2xl border-2 border-dashed cursor-pointer transition-all select-none ${batchDragOver ? 'border-sky-500 bg-sky-500/10' : 'border-white/10 hover:border-sky-500/50 hover:bg-white/5'}`}
              >
                <Upload size={22} className="text-zinc-500" />
                <span className="text-sm font-black text-zinc-400 uppercase tracking-widest">Selecionar ou arrastar imagens</span>
                <span className="text-[10px] text-zinc-600 font-bold">JPG · PNG · WEBP · até 138 painéis</span>
              </div>
              <input
                ref={batchInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                className="hidden"
                onChange={e => { handleBatchFilesSelect(e.target.files!); e.target.value = ''; }}
              />

              {/* Fila de arquivos selecionados */}
              {batchFiles.length > 0 && (
                <div className="bg-[var(--card-bg)] rounded-2xl border border-[var(--border-color)] overflow-hidden">
                  {/* Cabeçalho da fila */}
                  <div className="flex items-center justify-between px-5 py-3 border-b border-[var(--border-color)]">
                    <span className="text-xs font-black text-zinc-400 uppercase tracking-widest">
                      {batchFiles.length} {batchFiles.length !== 1 ? 'imagens' : 'imagem'} &nbsp;·&nbsp;
                      <span className="text-emerald-400">{batchFiles.filter(f => f.status === 'done').length} ok</span>
                      {batchFiles.filter(f => f.status === 'error').length > 0 && (
                        <span className="text-rose-400"> &nbsp;·&nbsp; {batchFiles.filter(f => f.status === 'error').length} erro{batchFiles.filter(f => f.status === 'error').length !== 1 ? 's' : ''}</span>
                      )}
                    </span>
                    <button
                      onClick={() => setBatchFiles(prev => prev.filter(f => f.status === 'pending' || f.status === 'uploading'))}
                      disabled={batchUploading}
                      className="text-[10px] font-black text-zinc-600 hover:text-rose-400 uppercase tracking-widest transition-colors disabled:opacity-30"
                    >
                      Limpar concluídos
                    </button>
                  </div>

                  {/* Erro do lote em texto: antes a mensagem so existia no
                      title da miniatura (tooltip), entao na pratica o painel
                      mostrava um icone vermelho sem dizer o que aconteceu. */}
                  {batchFiles.find(f => f.status === 'error' && f.error) && (
                    <p role="alert" className="px-5 py-3 text-xs font-bold text-rose-400 border-b border-[var(--border-color)]">
                      {batchFiles.find(f => f.status === 'error' && f.error)!.error}
                    </p>
                  )}

                  {/* Lista de miniaturas */}
                  <div className="max-h-60 overflow-y-auto p-3 grid grid-cols-4 sm:grid-cols-6 gap-2">
                    {batchFiles.map((f, i) => (
                      <div key={i} className="relative aspect-square rounded-xl overflow-hidden bg-zinc-900 border border-[var(--border-color)] group">
                        <img src={f.preview} alt="" className="w-full h-full object-cover" />
                        {/* Status overlay */}
                        <div className={`absolute inset-0 flex items-center justify-center transition-all ${f.status === 'pending' ? 'bg-black/0' : 'bg-black/50'}`}>
                          {f.status === 'uploading' && <div className="w-5 h-5 border-2 border-sky-500/30 border-t-sky-500 rounded-full animate-spin" />}
                          {f.status === 'done' && <CheckCircle2 size={20} className="text-emerald-400" />}
                          {f.status === 'error' && <span title={f.error}><AlertCircle size={20} className="text-rose-400" /></span>}
                        </div>
                        {/* Número de ordem */}
                        <div className="absolute bottom-1 left-1 bg-black/60 rounded px-1 text-[8px] font-black text-zinc-300">
                          {i + 1}
                        </div>
                        {/* Remover (só pendentes) */}
                        {f.status === 'pending' && !batchUploading && (
                          <button
                            onClick={e => { e.stopPropagation(); setBatchFiles(prev => prev.filter((_, idx) => idx !== i)); URL.revokeObjectURL(f.preview); }}
                            className="absolute top-1 right-1 p-0.5 bg-rose-600/80 rounded opacity-0 group-hover:opacity-100 transition-all"
                          >
                            <X size={10} className="text-white" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Reenvio depois de falha: sem isto, arquivo em erro não volta
                  para a fila e o único jeito de tentar de novo era recarregar
                  a página inteira (relato do cliente em 17/09). */}
              {batchFiles.some(f => f.status === 'error') && !batchUploading && (
                <button
                  onClick={() => setBatchFiles(prev => prev.map(f => f.status === 'error' ? { ...f, status: 'pending', error: undefined } : f))}
                  className="flex items-center justify-center gap-2 w-full py-3 rounded-2xl text-xs font-black uppercase tracking-widest bg-white/5 text-zinc-300 hover:bg-white/10 transition-all"
                >
                  <RefreshCw size={14} /> Tentar novamente ({batchFiles.filter(f => f.status === 'error').length})
                </button>
              )}

              {/* Botão de envio em lote */}
              {batchFiles.filter(f => f.status === 'pending').length > 0 && (
                <button
                  onClick={handleBatchUpload}
                  disabled={batchUploading}
                  className={`flex items-center justify-center gap-2 w-full py-4 rounded-2xl text-sm font-black uppercase tracking-widest transition-all disabled:opacity-50 ${batchLanguage === 'original' ? 'bg-sky-600 hover:bg-sky-500' : 'bg-rose-600 hover:bg-rose-500'}`}
                >
                  {batchUploading
                    ? <><div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" /> Enviando...</>
                    : <><Upload size={16} /> Enviar {batchFiles.filter(f => f.status === 'pending').length} {batchFiles.filter(f => f.status === 'pending').length !== 1 ? 'imagens' : 'imagem'} {batchLanguage !== 'original' ? `· Idioma ${batchLanguage.toUpperCase()}` : '· Base'}</>
                  }
                </button>
              )}

              {/* Alternativa: colar URL */}
              <div className="flex gap-3">
                <input
                  type="text"
                  value={newPanelUrl}
                  onChange={e => setNewPanelUrl(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && handleAddPanel()}
                  placeholder="Ou cole a URL da imagem..."
                  className="flex-1 bg-black/5 dark:bg-white/5 border border-[var(--border-color)] rounded-2xl px-4 py-3 text-[var(--text-color)] text-sm font-bold outline-none focus:border-rose-500 transition-colors"
                />
                <button
                  onClick={handleAddPanel}
                  disabled={addingPanel || !newPanelUrl.trim()}
                  className="flex items-center gap-2 px-5 py-3 bg-rose-600 rounded-2xl text-sm font-black uppercase tracking-widest hover:bg-rose-500 transition-all disabled:opacity-50"
                >
                  {addingPanel ? <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" /> : <><ImagePlus size={16} /> Adicionar</>}
                </button>
              </div>
            </div>

            {loadingPanels ? (
              <div className="flex items-center justify-center h-40"><div className="w-8 h-8 border-4 border-rose-500/20 border-t-rose-500 rounded-full animate-spin" /></div>
            ) : panelsList.length === 0 ? (
              <div className="bg-[var(--card-bg)] rounded-[2.5rem] border border-[var(--border-color)] p-16 text-center">
                <p className="text-zinc-600 text-xs font-black uppercase tracking-widest">Nenhum painel</p>
                <p className="text-zinc-700 text-xs mt-2">Faça upload de imagens ou cole URLs acima</p>
              </div>
            ) : (
              // Grade única, a mesma do Meu Estúdio (frente A, item 6): apagar um
              // ou vários, trocar a imagem no lugar, trocar ou remover o balão
              // de um idioma. Cada ação grava só o painel dela no servidor.
              <GradePaineis
                episodeId={selectedEpisode._id || selectedEpisode.id}
                panels={panelsList}
                onMudar={atualizar => setPanelsList(prev => atualizar(prev))}
                permitirUrl
              />
            )}
          </div>
        )}

        {/* ANÚNCIOS */}
        {currentSubView === ViewMode.ADMIN_ADS && (
          <div className="max-w-4xl animate-apple">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-8 md:flex-nowrap md:gap-0">
              <h2 className="text-2xl sm:text-4xl font-black tracking-tighter">Anúncios</h2>
              <button onClick={openNewAd} className="flex items-center gap-2 px-6 py-3 bg-rose-600 rounded-2xl text-sm font-black uppercase tracking-widest hover:bg-rose-500 transition-all">
                <Plus size={16} /> Novo Anúncio
              </button>
            </div>

            {loadingAds ? (
              <div className="flex items-center justify-center h-40"><div className="w-8 h-8 border-4 border-rose-500/20 border-t-rose-500 rounded-full animate-spin" /></div>
            ) : (
              <>
              <p className="text-zinc-500 text-xs font-bold mb-4">
                Ordem de exibição: Google AdSense (quando o ID do bloco está nas Configurações), depois anúncios de terceiros, depois a promoção das produções da Lorflux.
              </p>
              {(['terceiro', 'promocao'] as const).map(tipo => {
                const lista = adsList.filter(a => (a.tipo === 'promocao' ? 'promocao' : 'terceiro') === tipo);
                return (
              <div key={tipo} className="mb-8">
              <h3 className="text-[11px] font-black text-zinc-400 uppercase tracking-widest mb-3">{tipo === 'terceiro' ? 'Anúncios de terceiros' : 'Promoção das produções da Lorflux'}</h3>
              <div className="bg-[var(--card-bg)] rounded-[2.5rem] border border-[var(--border-color)] overflow-hidden">
                {lista.length === 0 ? (
                  <div className="p-16 text-center">
                    <p className="text-zinc-600 text-xs font-black uppercase tracking-widest">Nenhum anúncio cadastrado</p>
                    <p className="text-zinc-700 text-xs mt-2">Clique em "Novo Anúncio" para começar</p>
                  </div>
                ) : (
                  <div className="divide-y divide-white/5">
                    {lista.map((ad) => {
                      const id = ad._id || ad.id;
                      return (
                        <div key={id} className="flex flex-wrap items-center gap-3 p-4 hover:bg-white/5 transition-all sm:flex-nowrap sm:gap-5 sm:p-5">
                          <div className="w-20 h-14 bg-zinc-800 rounded-lg overflow-hidden shrink-0 border border-[var(--border-color)]">
                            <ImageWithFallback src={ad.image_url || ad.video?.capa_url || ''} className="w-full h-full object-cover" alt={ad.title} />
                          </div>
                          <div className="flex-1 min-w-0">
                            <h4 className="font-bold text-sm truncate">{ad.title}</h4>
                            {ad.advertiser && <p className="text-zinc-500 text-xs mt-0.5">{ad.advertiser}</p>}
                            <div className="flex gap-3 mt-1 flex-wrap">
                              <span className={`text-[9px] font-black uppercase tracking-widest ${ad.isActive ? 'text-emerald-400' : 'text-zinc-600'}`}>{ad.isActive ? 'ATIVO' : 'INATIVO'}</span>
                              <span className="text-[9px] font-black text-zinc-600 uppercase tracking-widest">{ad.impressions ?? 0} imp · {ad.clicks ?? 0} cliques</span>
                              <span data-testid={`anuncio-selo-formato-${id}`} className={`text-[9px] font-black uppercase tracking-widest ${ad.formato ? 'text-violet-400' : 'text-amber-400'}`}>
                                {ad.formato ? DADOS_DO_FORMATO[ad.formato as LugarDoAnuncio].nome : 'Sem formato: aparece nos dois lugares'}
                              </span>
                              {ad.video && (
                                <span data-testid={`anuncio-selo-video-${id}`} title={ad.video.motivo || undefined} className={`text-[9px] font-black uppercase tracking-widest ${ad.video.estado === 'pronto' ? 'text-sky-400' : ad.video.estado === 'recusado' || ad.video.estado === 'erro' ? 'text-rose-500' : 'text-amber-400'}`}>
                                  {ad.video.estado === 'pronto' ? 'VÍDEO PRONTO' : ad.video.estado === 'recusado' ? 'VÍDEO RECUSADO' : ad.video.estado === 'erro' ? 'VÍDEO COM ERRO' : 'VÍDEO CONVERTENDO'}
                                </span>
                              )}
                            </div>
                            {/* O motivo à vista (tooltip não aparece em tela de toque). */}
                            {ad.video && (ad.video.estado === 'recusado' || ad.video.estado === 'erro') && ad.video.motivo && (
                              <p data-testid={`anuncio-motivo-video-${id}`} className="text-[11px] text-rose-400 mt-1">{ad.video.motivo}</p>
                            )}
                          </div>
                          <div className="flex items-center gap-2 shrink-0 w-full sm:w-auto">
                            {ad.destino_rotulo && <span data-testid={`anuncio-abre-${id}`} title="Abre na Lorflux" className="max-w-[14rem] truncate px-2 py-1 bg-rose-500/10 rounded-lg text-[10px] font-black text-rose-300">{ad.destino_rotulo.obra ?? 'Obra apagada'}{ad.destino_rotulo.capitulo ? ` · Cap. ${ad.destino_rotulo.capitulo.episode_number}` : ''}</span>}
                            {ad.link_url && <a href={ad.link_url} target="_blank" rel="noreferrer" className="p-2 bg-white/5 rounded-lg text-zinc-500 hover:text-white transition-all"><ExternalLink size={15} /></a>}
                            <button onClick={() => handleToggleAd(ad)} className="p-2 bg-white/5 rounded-lg transition-all" title={ad.isActive ? 'Desativar' : 'Ativar'}>
                              {ad.isActive ? <ToggleRight size={18} className="text-emerald-400" /> : <ToggleLeft size={18} className="text-zinc-600" />}
                            </button>
                            <button onClick={() => openEditAd(ad)} className="p-2 bg-white/5 rounded-lg text-zinc-400 hover:text-white transition-all" title="Editar"><Film size={15} /></button>
                            <button onClick={() => handleDeleteAd(id)} className="p-2 bg-rose-600/10 rounded-lg text-rose-500 hover:bg-rose-600 hover:text-white transition-all"><Trash2 size={15} /></button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
              </div>
                );
              })}
              <AdsReport />
              </>
            )}
          </div>
        )}

        {/* CONFIGURAÇÕES GLOBAIS */}
        {/* ROYALTIES (Fase 3) */}
        {currentSubView === ViewMode.ADMIN_ROYALTIES && <RoyaltiesPanel />}

        {/* FILA DE APROVAÇÃO + CANAIS (Fase 5 Bloco 1, Task 10) */}
        {currentSubView === ViewMode.ADMIN_APROVACOES && (
          <AprovacoesPanel onCountChange={setAprovacoesCount} onNaoClassificadasChange={setNaoClassificadasCount} />
        )}
        {currentSubView === ViewMode.ADMIN_CANAIS && <CanaisPanel />}

        {/* COLEÇÕES (projeto 806283): moderação de capa e coleção */}
        {currentSubView === ViewMode.ADMIN_COLECOES && <ColecoesPanel />}

        {/* FILA DE REVISÃO DA CURADORIA (Fase 5 Bloco 3, Task 7) — onChange
            refaz os badges pela mesma request da Fila de Aprovação. */}
        {currentSubView === ViewMode.ADMIN_CURADORIA && (
          <CuradoriaPanel onChange={refetchAprovacoesBadges} onAbrirCanais={() => setSubView(ViewMode.ADMIN_CANAIS)} />
        )}

        {currentSubView === ViewMode.ADMIN_SETTINGS && (
          <div className="max-w-2xl animate-apple">
            <h2 className="text-2xl sm:text-4xl font-black tracking-tighter mb-8">Configurações</h2>

            {loadingSettings ? (
              <div className="flex items-center justify-center h-40">
                <div className="w-8 h-8 border-4 border-rose-500/20 border-t-rose-500 rounded-full animate-spin" />
              </div>
            ) : (
              <form onSubmit={handleSaveSettings} className="bg-[var(--card-bg)] rounded-[2.5rem] border border-[var(--border-color)] p-8 space-y-8">

                {/* Plataforma */}
                <div>
                  <p className="text-[9px] font-black text-zinc-500 uppercase tracking-widest mb-4">Plataforma</p>
                  <div className="space-y-4">
                    <div>
                      <label className="text-xs font-bold text-zinc-400 block mb-1">Tagline <span className="text-zinc-600 font-normal">(exibida na tela de login)</span></label>
                      <input
                        type="text"
                        placeholder="Cinematic Comics. O futuro é aqui."
                        value={settingsForm.platform_tagline}
                        onChange={e => setSettingsForm(p => ({ ...p, platform_tagline: e.target.value }))}
                        className="w-full bg-white/5 border border-[var(--border-color)] rounded-xl px-4 py-3 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-rose-500/50"
                      />
                    </div>
                    <div>
                      <label className="text-xs font-bold text-zinc-400 block mb-1">Bunny CDN Base URL <span className="text-zinc-600 font-normal">(URL base dos vídeos)</span></label>
                      <input
                        type="text"
                        placeholder="https://vz-fbaa1d24-d2c.b-cdn.net"
                        value={settingsForm.bunny_cdn_base}
                        onChange={e => setSettingsForm(p => ({ ...p, bunny_cdn_base: e.target.value }))}
                        className="w-full bg-white/5 border border-[var(--border-color)] rounded-xl px-4 py-3 text-sm font-mono text-white placeholder-zinc-600 focus:outline-none focus:border-rose-500/50"
                      />
                    </div>
                  </div>
                </div>

                {/* Preços */}
                <div>
                  <p className="text-[9px] font-black text-zinc-500 uppercase tracking-widest mb-4">Preços</p>
                  <div className="space-y-4">
                    <div>
                      <label className="text-xs font-bold text-zinc-400 block mb-1">Preço Premium <span className="text-zinc-600 font-normal">(exibido ao usuário)</span></label>
                      <input
                        type="text"
                        placeholder="R$ 3,99"
                        value={settingsForm.premium_price_display}
                        onChange={e => setSettingsForm(p => ({ ...p, premium_price_display: e.target.value }))}
                        className="w-full bg-white/5 border border-[var(--border-color)] rounded-xl px-4 py-3 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-rose-500/50"
                      />
                    </div>
                    <div>
                      <label className="text-xs font-bold text-zinc-400 block mb-1">CPM Rate <span className="text-zinc-600 font-normal">(R$ por 1.000 impressões)</span></label>
                      <input
                        type="number"
                        step="0.01"
                        placeholder="15.00"
                        value={settingsForm.premium_cpm_rate}
                        onChange={e => setSettingsForm(p => ({ ...p, premium_cpm_rate: e.target.value }))}
                        className="w-full bg-white/5 border border-[var(--border-color)] rounded-xl px-4 py-3 text-sm font-mono text-white placeholder-zinc-600 focus:outline-none focus:border-rose-500/50"
                      />
                    </div>
                  </div>
                </div>

                {/* Envio de episódios (Fase 7, frente A): limites que o Vin deu em 25/11/2026.
                    Painéis contados depois do corte das páginas altas; MB somados nos
                    arquivos originais da pasta. Vazio ou inválido = 100 e 20
                    (services/envioEpisodioService.js). */}
                <div>
                  <p className="text-[9px] font-black text-zinc-500 uppercase tracking-widest mb-4">Envio de episódios</p>
                  <div>
                    <label htmlFor="limite_paineis_episodio" className="text-xs font-bold text-zinc-400 block mb-1">Limite de painéis por episódio <span className="text-zinc-600 font-normal">(contado depois do corte das páginas altas; vazio = 100)</span></label>
                    <input
                      id="limite_paineis_episodio"
                      type="number"
                      min="1"
                      placeholder="100"
                      value={settingsForm.limite_paineis_episodio}
                      onChange={e => setSettingsForm(p => ({ ...p, limite_paineis_episodio: e.target.value }))}
                      className="w-full bg-white/5 border border-[var(--border-color)] rounded-xl px-4 py-3 text-sm font-mono text-white placeholder-zinc-600 focus:outline-none focus:border-rose-500/50"
                    />
                  </div>
                  <div className="mt-4">
                    <label htmlFor="limite_mb_episodio" className="text-xs font-bold text-zinc-400 block mb-1">Limite de MB por episódio <span className="text-zinc-600 font-normal">(opcional: vazio ou 0 = sem limite, o autor não é barrado pelo peso; um número liga o limite sobre a soma dos arquivos da pasta, antes do corte)</span></label>
                    <input
                      id="limite_mb_episodio"
                      type="number"
                      min="0"
                      placeholder="sem limite"
                      value={settingsForm.limite_mb_episodio}
                      onChange={e => setSettingsForm(p => ({ ...p, limite_mb_episodio: e.target.value }))}
                      className="w-full bg-white/5 border border-[var(--border-color)] rounded-xl px-4 py-3 text-sm font-mono text-white placeholder-zinc-600 focus:outline-none focus:border-rose-500/50"
                    />
                  </div>
                  {/* Frente A, item 9: tamanho máximo do vídeo que o AUTOR envia pelo
                      portal (V-Show e Anicom). Vazio ou inválido = 800, o mesmo teto
                      do envio de vídeo do admin (services/videoAutorService.js). */}
                  <div className="mt-4">
                    <label htmlFor="limite_mb_video" className="text-xs font-bold text-zinc-400 block mb-1">Limite de MB do vídeo do autor <span className="text-zinc-600 font-normal">(V-Show e Anicom pelo Meu Estúdio; vazio = 800)</span></label>
                    <input
                      id="limite_mb_video"
                      type="number"
                      min="1"
                      placeholder="800"
                      value={settingsForm.limite_mb_video}
                      onChange={e => setSettingsForm(p => ({ ...p, limite_mb_video: e.target.value }))}
                      className="w-full bg-white/5 border border-[var(--border-color)] rounded-xl px-4 py-3 text-sm font-mono text-white placeholder-zinc-600 focus:outline-none focus:border-rose-500/50"
                    />
                  </div>
                </div>

                {/* Anúncios */}
                <div>
                  <p className="text-[9px] font-black text-zinc-500 uppercase tracking-widest mb-4">Anúncios</p>
                  <div className="space-y-4">
                    <div>
                      <label className="text-xs font-bold text-zinc-400 block mb-1">Segundos para pular anúncio</label>
                      <input
                        type="number"
                        min="0"
                        max="60"
                        placeholder="5"
                        value={settingsForm.ad_skip_seconds}
                        onChange={e => setSettingsForm(p => ({ ...p, ad_skip_seconds: e.target.value }))}
                        className="w-full bg-white/5 border border-[var(--border-color)] rounded-xl px-4 py-3 text-sm font-mono text-white placeholder-zinc-600 focus:outline-none focus:border-rose-500/50"
                      />
                    </div>
                    <div>
                      <label className="text-xs font-bold text-zinc-400 block mb-1">Frequência de anúncio no feed <span className="text-zinc-600 font-normal">(exibir a cada N séries)</span></label>
                      <input
                        type="number"
                        min="1"
                        placeholder="4"
                        value={settingsForm.ad_frequency_feed}
                        onChange={e => setSettingsForm(p => ({ ...p, ad_frequency_feed: e.target.value }))}
                        className="w-full bg-white/5 border border-[var(--border-color)] rounded-xl px-4 py-3 text-sm font-mono text-white placeholder-zinc-600 focus:outline-none focus:border-rose-500/50"
                      />
                    </div>
                    <div>
                      <label className="text-xs font-bold text-zinc-400 block mb-1">Frequência de anúncio no webtoon <span className="text-zinc-600 font-normal">(exibir a cada N painéis)</span></label>
                      <input
                        type="number"
                        min="1"
                        placeholder="7"
                        value={settingsForm.ad_frequency_webtoon}
                        onChange={e => setSettingsForm(p => ({ ...p, ad_frequency_webtoon: e.target.value }))}
                        className="w-full bg-white/5 border border-[var(--border-color)] rounded-xl px-4 py-3 text-sm font-mono text-white placeholder-zinc-600 focus:outline-none focus:border-rose-500/50"
                      />
                    </div>
                  </div>
                </div>

                {/* Google AdSense */}
                <div>
                  <p className="text-[9px] font-black text-zinc-500 uppercase tracking-widest mb-4">Google AdSense</p>
                  <div className="space-y-4">
                    <div>
                      <label className="text-xs font-bold text-zinc-400 block mb-1">Publisher ID <span className="text-zinc-600 font-normal">(data-ad-client)</span></label>
                      <input
                        type="text"
                        placeholder="ca-pub-XXXXXXXXXXXXXXXX"
                        value={settingsForm.adsense_client_id}
                        onChange={e => setSettingsForm(p => ({ ...p, adsense_client_id: e.target.value }))}
                        className="w-full bg-white/5 border border-[var(--border-color)] rounded-xl px-4 py-3 text-sm font-mono text-white placeholder-zinc-600 focus:outline-none focus:border-rose-500/50"
                      />
                    </div>
                    <div>
                      <label className="text-xs font-bold text-zinc-400 block mb-1">Slot ID <span className="text-zinc-600 font-normal">(data-ad-slot)</span></label>
                      <input
                        type="text"
                        placeholder="XXXXXXXXXX"
                        value={settingsForm.adsense_slot_id}
                        onChange={e => setSettingsForm(p => ({ ...p, adsense_slot_id: e.target.value }))}
                        className="w-full bg-white/5 border border-[var(--border-color)] rounded-xl px-4 py-3 text-sm font-mono text-white placeholder-zinc-600 focus:outline-none focus:border-rose-500/50"
                      />
                      <p className="text-[10px] text-zinc-600 mt-1">Gere o Slot ID no painel do Google AdSense em <span className="font-mono">Anúncios → Por unidade de anúncio</span>.</p>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-4">
                  <button
                    type="submit"
                    disabled={savingSettings}
                    className="px-8 py-3 bg-rose-600 rounded-2xl text-sm font-black uppercase tracking-widest hover:bg-rose-500 transition-all disabled:opacity-50"
                  >
                    {savingSettings ? 'Salvando...' : 'Salvar'}
                  </button>
                  {settingsMsg && (
                    <p className={`text-xs font-bold ${settingsMsg.includes('Erro') ? 'text-rose-400' : 'text-emerald-400'}`}>
                      {settingsMsg}
                    </p>
                  )}
                </div>
              </form>
            )}
          </div>
        )}

        {/* USUÁRIOS */}
        {(currentSubView === ViewMode.ADMIN_USERS || currentSubView === ViewMode.ADMIN_PAYMENTS) && (
          <div className="max-w-4xl animate-apple">
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-2xl sm:text-4xl font-black tracking-tighter">
                {currentSubView === ViewMode.ADMIN_PAYMENTS ? 'Assinantes Premium' : 'Usuários'}
              </h2>
              <span className="text-xs font-bold text-zinc-500">{usersTotal} total</span>
            </div>

            {/* Filtros */}
            {currentSubView === ViewMode.ADMIN_USERS && (
              <div className="flex gap-2 mb-6">
                {(['all', 'premium', 'admin'] as const).map(f => (
                  <button key={f} onClick={() => { setUserFilter(f); loadUsers(1, f); }}
                    className={`px-4 py-2 rounded-xl text-xs font-black uppercase tracking-widest transition-all ${userFilter === f ? 'bg-rose-600 text-white' : 'bg-white/5 text-zinc-500 hover:bg-white/10'}`}>
                    {f === 'all' ? 'Todos' : f === 'premium' ? 'Premium' : 'Admin'}
                  </button>
                ))}
              </div>
            )}

            {loadingUsers ? (
              <div className="flex items-center justify-center h-40"><div className="w-8 h-8 border-4 border-rose-500/20 border-t-rose-500 rounded-full animate-spin" /></div>
            ) : (
              <div className="bg-[var(--card-bg)] rounded-[2.5rem] border border-[var(--border-color)] overflow-hidden">
                {usersList.length === 0 ? (
                  <div className="p-16 text-center">
                    <p className="text-zinc-600 text-xs font-black uppercase tracking-widest">Nenhum usuário encontrado</p>
                  </div>
                ) : (
                  <div className="divide-y divide-white/5">
                    {(currentSubView === ViewMode.ADMIN_PAYMENTS ? usersList.filter(u => u.isPremium) : usersList).map((u) => {
                      const uid = u._id || u.id;
                      return (
                        <div key={uid} className="flex flex-wrap items-center gap-3 px-4 py-4 hover:bg-white/5 transition-all sm:flex-nowrap sm:gap-4 sm:px-6">
                          <div className="w-9 h-9 rounded-full bg-zinc-800 border border-[var(--border-color)] shrink-0 flex items-center justify-center text-xs font-black text-zinc-400">
                            {(u.nome || u.email || '?')[0].toUpperCase()}
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="font-bold text-sm truncate">{u.nome || '—'}</p>
                            <p className="text-zinc-500 text-xs truncate">{u.email}</p>
                          </div>
                          <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end w-full sm:w-auto">
                            {u.role !== 'user' && (
                              <span className="text-[9px] font-black uppercase tracking-widest px-2 py-1 rounded-lg bg-violet-600/20 text-violet-400">{u.role}</span>
                            )}
                            <button onClick={() => handleTogglePremium(u)}
                              className={`text-[9px] font-black uppercase tracking-widest px-2 py-1 rounded-lg transition-all ${u.isPremium ? 'bg-amber-500/20 text-amber-400 hover:bg-amber-500/40' : 'bg-white/5 text-zinc-600 hover:bg-white/10'}`}>
                              {u.isPremium ? 'PREMIUM' : 'free'}
                            </button>
                            <button onClick={() => handleToggleActive(u)}
                              className={`text-[9px] font-black uppercase tracking-widest px-2 py-1 rounded-lg transition-all ${u.isActive ? 'bg-emerald-500/10 text-emerald-500 hover:bg-rose-600/20 hover:text-rose-400' : 'bg-rose-600/10 text-rose-400 hover:bg-emerald-500/10 hover:text-emerald-400'}`}>
                              {u.isActive ? 'ATIVO' : 'INATIVO'}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Paginação */}
            {usersPages > 1 && (
              <div className="flex justify-center gap-2 mt-6">
                {Array.from({ length: usersPages }, (_, i) => i + 1).map(p => (
                  <button key={p} onClick={() => loadUsers(p, userFilter)}
                    className={`w-9 h-9 rounded-xl text-xs font-black transition-all ${p === usersPage ? 'bg-rose-600 text-white' : 'bg-white/5 text-zinc-500 hover:bg-white/10'}`}>
                    {p}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </main>

      {/* Input de arquivo oculto para upload de thumbnail */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleThumbnailFileChange}
      />
      {/* Input oculto para thumbnail de episódio */}
      <input ref={epThumbFileRef} type="file" accept="image/*" className="hidden" onChange={handleEpThumbFileChange} />
      {/* Input de arquivo oculto para upload de vídeo para Bunny Stream */}
      <input
        ref={videoFileInputRef}
        type="file"
        accept="video/mp4,video/quicktime,video/x-matroska"
        className="hidden"
        onChange={handleVideoFileChange}
      />


      {/* Modal — Legendas e capas por idioma */}
      {midiaIdioma && (
        <MidiaPorIdioma
          key={`${midiaIdioma.alvo}-${midiaIdioma.item._id || midiaIdioma.item.id}`}
          alvo={midiaIdioma.alvo}
          id={String(midiaIdioma.item._id || midiaIdioma.item.id)}
          titulo={midiaIdioma.item.title}
          semLegenda={midiaIdioma.alvo === 'obra' || selectedSeries?.content_type === 'hiqua'}
          subtitles={midiaIdioma.item.subtitles}
          capas={midiaIdioma.alvo === 'obra' ? midiaIdioma.item.coverByLang : midiaIdioma.item.thumbnailByLang}
          onClose={() => setMidiaIdioma(null)}
          onChange={(r) => {
            const alvoId = String(midiaIdioma.item._id || midiaIdioma.item.id);
            if (midiaIdioma.alvo === 'obra') setContentList(prev => prev.map(c => String(c._id || c.id) === alvoId ? { ...c, ...(r.coverByLang ? { coverByLang: r.coverByLang } : {}) } : c));
            else setEpisodes(prev => prev.map(e => String(e._id || e.id) === alvoId ? { ...e, ...(r.subtitles ? { subtitles: r.subtitles } : {}), ...(r.thumbnailByLang ? { thumbnailByLang: r.thumbnailByLang } : {}) } : e));
          }}
        />
      )}

      {/* Modal — Labels de Áudio HLS */}
      {audioLabelModal && (
        <div className="fixed inset-0 z-[3000] bg-black/80 backdrop-blur-xl flex items-center justify-center p-3 sm:p-6">
          <div className="bg-[var(--card-bg)] rounded-[2.5rem] border border-[var(--border-color)] p-5 sm:p-10 w-full max-w-md">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-xl font-black tracking-tighter">Faixas de Áudio</h3>
              <button onClick={() => setAudioLabelModal(null)} className="text-zinc-500 hover:text-white transition-all"><X size={24} /></button>
            </div>
            <p className="text-zinc-500 text-xs mb-6">Renomeie as faixas que aparecem no player (ex: PT-BR, English, Español, 中文). Deixe em branco para usar o nome padrão.</p>
            <div className="space-y-3">
              {audioLabelsForm.map((label, i) => (
                <div key={i} className="flex items-center gap-3">
                  <span className="text-zinc-500 text-xs font-black w-16 shrink-0">Faixa {i + 1}</span>
                  <input
                    value={label}
                    onChange={e => { const copy = [...audioLabelsForm]; copy[i] = e.target.value; setAudioLabelsForm(copy); }}
                    placeholder={`Ex: ${['PT-BR', 'English', 'Español', '中文'][i] || `Faixa ${i + 1}`}`}
                    className="flex-1 bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 text-sm focus:border-violet-500 focus:ring-1 focus:ring-violet-500 outline-none transition-all"
                  />
                </div>
              ))}
            </div>
            <div className="flex gap-3 mt-8">
              <button onClick={() => setAudioLabelModal(null)} className="flex-1 py-3 rounded-2xl bg-white/5 text-zinc-400 font-bold text-sm hover:bg-white/10 transition-all">Cancelar</button>
              <button
                onClick={handleSaveAudioLabels}
                disabled={savingAudioLabels}
                className="flex-1 py-3 rounded-2xl bg-violet-600 text-white font-bold text-sm hover:bg-violet-500 transition-all disabled:opacity-50"
              >
                {savingAudioLabels ? 'Salvando...' : 'Salvar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal — Thumbnail do Episódio */}
      {epThumbModal && (
        <div className="fixed inset-0 z-[3000] bg-black/80 backdrop-blur-xl flex items-center justify-center p-3 sm:p-6">
          <div className="bg-[var(--card-bg)] rounded-[2.5rem] border border-[var(--border-color)] p-5 sm:p-10 w-full max-w-md">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-xl font-black tracking-tighter">Thumbnail do Episódio</h3>
              <button onClick={() => setEpThumbModal(null)} className="text-zinc-500 hover:text-white transition-all"><X size={24} /></button>
            </div>
            <p className="text-xs text-zinc-600 font-bold mb-6 truncate">Ep.{epThumbModal.ep.episode_number} — {epThumbModal.ep.title}</p>

            {/* Preview */}
            <div className="w-full h-36 rounded-2xl overflow-hidden mb-6 bg-zinc-900">
              <ImageWithFallback src={epThumbModal.url || epThumbModal.ep.thumbnail} className="w-full h-full object-cover" alt="preview" />
            </div>

            <div className="space-y-3">
              <input
                type="url"
                placeholder="https://cdn.exemplo.com/thumb.jpg"
                value={epThumbModal.url}
                onChange={e => setEpThumbModal(m => m ? { ...m, url: e.target.value } : m)}
                className="w-full bg-black/5 dark:bg-white/5 border border-[var(--border-color)] rounded-2xl px-5 py-3 text-sm text-[var(--text-color)] focus:outline-none focus:border-rose-500 transition-all"
              />
              <button
                onClick={() => epThumbFileRef.current?.click()}
                className="w-full flex items-center justify-center gap-2 py-3 bg-white/5 rounded-2xl text-sm font-bold text-zinc-400 hover:text-white hover:bg-white/10 transition-all border border-[var(--border-color)]"
              >
                <Upload size={15} /> Fazer upload de imagem
              </button>
            </div>

            <div className="flex gap-3 mt-6">
              <button onClick={() => setEpThumbModal(null)} className="flex-1 py-3 bg-white/5 rounded-2xl text-sm font-bold text-zinc-400 hover:bg-white/10 transition-all">Cancelar</button>
              <button
                onClick={handleSaveEpThumb}
                disabled={savingEpThumb}
                className="flex-1 py-3 bg-rose-600 rounded-2xl text-sm font-black text-white hover:bg-rose-500 transition-all disabled:opacity-50"
              >
                {savingEpThumb ? 'Salvando...' : 'Salvar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal — Canais de Áudio */}

      {/* Modal — Nova Série (max-h + rolagem como Novo Episódio/Editar Série:
          com tags e classificação o formulário passa de 1.200px e, sem isso,
          topo e botão CRIAR SÉRIE ficavam fora da tela em notebook) */}
      {showCreateModal && (
        <div className="fixed inset-0 z-[3000] bg-black/80 backdrop-blur-xl flex items-center justify-center p-3 sm:p-6">
          <div className="bg-[var(--card-bg)] rounded-[2.5rem] border border-[var(--border-color)] p-5 sm:p-10 w-full max-w-lg max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-8">
              <h3 className="text-2xl font-black tracking-tighter">Nova Série</h3>
              <button onClick={() => setShowCreateModal(false)} className="text-zinc-500 hover:text-white transition-all"><X size={24} /></button>
            </div>

            <form onSubmit={handleCreateSeries} className="space-y-4">
              <FormField label="Título" value={newSeries.title} onChange={v => setNewSeries(s => ({ ...s, title: v }))} required />
              <FormField label="Gênero" value={newSeries.genre} onChange={v => setNewSeries(s => ({ ...s, genre: v }))} required />
              <FormField label="Descrição" value={newSeries.description} onChange={v => setNewSeries(s => ({ ...s, description: v }))} />
              <div>
                <label className="text-[10px] font-black text-zinc-500 uppercase tracking-widest block mb-2">Capa</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={coverFile ? coverFile.name : newSeries.cover_image}
                    onChange={e => { setCoverFile(null); setNewSeries(s => ({ ...s, cover_image: e.target.value })); }}
                    placeholder="URL da imagem ou selecione um arquivo..."
                    readOnly={!!coverFile}
                    className="flex-1 bg-black/5 dark:bg-white/5 border border-[var(--border-color)] rounded-2xl px-4 py-3 text-[var(--text-color)] text-sm font-bold outline-none focus:border-rose-500 transition-colors"
                  />
                  <label className="flex items-center gap-2 px-4 py-3 bg-black/5 dark:bg-white/5 border border-[var(--border-color)] rounded-2xl text-zinc-500 dark:text-zinc-400 hover:text-[var(--text-color)] hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer transition-all shrink-0">
                    <Camera size={16} />
                    <input type="file" accept="image/*" className="hidden" onChange={e => {
                      const f = e.target.files?.[0];
                      if (f) { setCoverFile(f); setNewSeries(s => ({ ...s, cover_image: '' })); }
                    }} />
                  </label>
                </div>
              </div>

              <div>
                <label className="text-[10px] font-black text-zinc-500 uppercase tracking-widest block mb-2">Tipo de Conteúdo</label>
                <select
                  value={newSeries.content_type}
                  onChange={e => setNewSeries(s => ({ ...s, content_type: e.target.value }))}
                  className="w-full bg-black/5 dark:bg-zinc-900 border border-[var(--border-color)] rounded-2xl px-4 py-3 text-[var(--text-color)] text-sm font-bold outline-none focus:border-rose-500"
                >
                  {CONTENT_TYPES.map(ct => <option key={ct.value} value={ct.value} className="bg-zinc-900 text-white">{ct.label}</option>)}
                </select>
              </div>

              <div>
                <label className="text-[10px] font-black text-zinc-500 uppercase tracking-widest block mb-2">Dia de lançamento</label>
                <select
                  value={newSeries.releaseDay === null ? '' : String(newSeries.releaseDay)}
                  onChange={e => setNewSeries(s => ({ ...s, releaseDay: e.target.value === '' ? null : Number(e.target.value) }))}
                  className="w-full bg-black/5 dark:bg-zinc-900 border border-[var(--border-color)] rounded-2xl px-4 py-3 text-[var(--text-color)] text-sm font-bold outline-none focus:border-rose-500"
                >
                  <option value="" className="bg-zinc-900 text-white">Nenhum (fora da agenda)</option>
                  {RELEASE_DAYS.map(d => <option key={d.value} value={d.value} className="bg-zinc-900 text-white">{d.label}</option>)}
                </select>
              </div>

              <label className="flex items-center gap-3 cursor-pointer">
                <input type="checkbox" checked={newSeries.isPremium} onChange={e => setNewSeries(s => ({ ...s, isPremium: e.target.checked }))} className="w-4 h-4 accent-rose-500" />
                <span className="text-sm font-bold text-[var(--text-color)]">Conteúdo Premium</span>
              </label>

              <TagsChipInput value={newSeries.tags} onChange={tags => setNewSeries(s => ({ ...s, tags }))} />

              <div>
                <label className="text-[10px] font-black text-zinc-500 uppercase tracking-widest block mb-2">Classificação etária</label>
                <select
                  value={newSeries.content_rating}
                  onChange={e => setNewSeries(s => ({ ...s, content_rating: e.target.value as any }))}
                  className="w-full bg-black/5 dark:bg-zinc-900 border border-[var(--border-color)] rounded-2xl px-4 py-3 text-[var(--text-color)] text-sm font-bold outline-none focus:border-rose-500"
                >
                  {CONTENT_RATINGS.map(r => <option key={r.value} value={r.value} className="bg-zinc-900 text-white">{r.label}</option>)}
                </select>
              </div>

              {/* Canal do ilustrador — atribuição de royalties (Fase 3) */}
              <div>
                <label className="text-[10px] font-black text-zinc-500 uppercase tracking-widest block mb-2">Canal / Ilustrador (royalties)</label>
                <select
                  value={newSeries.channelId}
                  onChange={e => setNewSeries(s => ({ ...s, channelId: e.target.value }))}
                  className="w-full bg-black/5 dark:bg-zinc-900 border border-[var(--border-color)] rounded-2xl px-4 py-3 text-[var(--text-color)] text-sm font-bold outline-none focus:border-rose-500"
                >
                  <option value="" className="bg-zinc-900 text-white">Sem canal (fora do rateio)</option>
                  {channels.map(ch => <option key={ch._id} value={ch._id} className="bg-zinc-900 text-white">{ch.name}</option>)}
                </select>
                <div className="flex gap-2 mt-2">
                  <input
                    type="text"
                    value={newChannelName}
                    onChange={e => setNewChannelName(e.target.value)}
                    placeholder="Criar canal novo (nome do ilustrador)..."
                    className="flex-1 bg-white/5 border border-[var(--border-color)] rounded-xl px-3 py-2 text-xs font-bold text-[var(--text-color)] outline-none focus:border-rose-500 transition-colors"
                  />
                  <button
                    type="button"
                    disabled={creatingChannel || !newChannelName.trim()}
                    onClick={async () => {
                      setCreatingChannel(true);
                      try {
                        const ch = await api.createChannel({ name: newChannelName.trim() });
                        setChannels(prev => [...prev, ch].sort((a, b) => a.name.localeCompare(b.name)));
                        setNewSeries(s => ({ ...s, channelId: ch._id }));
                        setNewChannelName('');
                      } catch { alert('Erro ao criar canal.'); }
                      finally { setCreatingChannel(false); }
                    }}
                    className="px-4 py-2 bg-white/5 border border-[var(--border-color)] rounded-xl text-[10px] font-black uppercase tracking-widest hover:bg-white/10 transition-all disabled:opacity-40"
                  >
                    {creatingChannel ? '...' : '+ Canal'}
                  </button>
                </div>
              </div>

              {createMsg && <p className={`text-sm font-bold text-center ${createMsg.includes('Erro') ? 'text-rose-500' : 'text-green-400'}`}>{createMsg}</p>}

              <button type="submit" disabled={creating || !newSeries.title || !newSeries.genre} className="w-full py-4 bg-rose-600 text-white font-black rounded-2xl hover:bg-rose-500 transition-all disabled:opacity-50 disabled:cursor-not-allowed">
                {creating ? 'Criando...' : 'CRIAR SÉRIE'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Modal — Novo Episódio */}
      {showEpisodeModal && (
        <div className="fixed inset-0 z-[3000] bg-black/80 backdrop-blur-xl flex items-center justify-center p-3 sm:p-6">
          <div className="bg-[var(--card-bg)] rounded-[2.5rem] border border-[var(--border-color)] p-5 sm:p-10 w-full max-w-lg max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-8">
              <h3 className="text-2xl font-black tracking-tighter">Novo Episódio</h3>
              <button onClick={() => setShowEpisodeModal(false)} className="text-zinc-500 hover:text-white transition-all"><X size={24} /></button>
            </div>

            <form onSubmit={handleCreateEpisode} className="space-y-4">
              <div>
                <label className="text-[10px] font-black text-zinc-500 uppercase tracking-widest block mb-2">Número do Episódio</label>
                <input
                  type="number" min={1}
                  value={newEpisode.episode_number}
                  onChange={e => setNewEpisode(ep => ({ ...ep, episode_number: parseInt(e.target.value) || 1 }))}
                  className="w-full bg-black/5 dark:bg-white/5 border border-[var(--border-color)] rounded-2xl px-4 py-3 text-[var(--text-color)] text-sm font-bold outline-none focus:border-rose-500 transition-colors"
                />
              </div>
              <FormField label="Título" value={newEpisode.title} onChange={v => setNewEpisode(ep => ({ ...ep, title: v }))} required />
              <FormField label="Descrição" value={newEpisode.description} onChange={v => setNewEpisode(ep => ({ ...ep, description: v }))} />
              <FormField label="URL da Thumbnail" value={newEpisode.thumbnail} onChange={v => setNewEpisode(ep => ({ ...ep, thumbnail: v }))} />

              <div className="bg-black/5 dark:bg-white/5 rounded-2xl p-4 space-y-3">
                <p className="text-[10px] font-black text-zinc-500 uppercase tracking-widest">Vídeo — opcional (envie pelo botão <Film size={10} className="inline" /> após criar)</p>
                <FormField label="Bunny Video ID (ex: abc-123-def)" value={newEpisode.bunnyVideoId} onChange={v => setNewEpisode(ep => ({ ...ep, bunnyVideoId: v }))} />
                <FormField label="Ou URL direta do vídeo (mp4/m3u8)" value={newEpisode.video_url} onChange={v => setNewEpisode(ep => ({ ...ep, video_url: v }))} />
              </div>

              <label className="flex items-center gap-3 cursor-pointer">
                <input type="checkbox" checked={newEpisode.isPremium} onChange={e => setNewEpisode(ep => ({ ...ep, isPremium: e.target.checked }))} className="w-4 h-4 accent-rose-500" />
                <span className="text-sm font-bold text-[var(--text-color)]">Episódio Premium</span>
              </label>

              {episodeMsg && <p className={`text-sm font-bold text-center ${episodeMsg.includes('Erro') ? 'text-rose-500' : 'text-green-400'}`}>{episodeMsg}</p>}

              <button type="submit" disabled={creatingEpisode || !newEpisode.title} className="w-full py-4 bg-rose-600 text-white font-black rounded-2xl hover:bg-rose-500 transition-all disabled:opacity-50 disabled:cursor-not-allowed">
                {creatingEpisode ? 'Criando...' : 'CRIAR EPISÓDIO'}
              </button>
            </form>
          </div>
        </div>
      )}
      {/* Modal — Editar Série (título/gênero/descrição sem recriar a obra) */}
      {editingSeries && (
        <div className="fixed inset-0 z-[3000] bg-black/80 backdrop-blur-xl flex items-center justify-center p-3 sm:p-6">
          <div className="bg-[var(--card-bg)] rounded-[2.5rem] border border-[var(--border-color)] p-5 sm:p-10 w-full max-w-lg max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-8">
              <h3 className="text-2xl font-black tracking-tighter">Editar Série</h3>
              <button onClick={() => setEditingSeries(null)} className="text-zinc-500 hover:text-white transition-all"><X size={24} /></button>
            </div>
            <form onSubmit={handleSaveSeriesEdit} className="space-y-4">
              <FormField label="Título *" value={editSeriesForm.title} onChange={v => setEditSeriesForm(f => ({ ...f, title: v }))} required />
              <FormField label="Gênero *" value={editSeriesForm.genre} onChange={v => setEditSeriesForm(f => ({ ...f, genre: v }))} required />
              <div>
                <label className="text-[10px] font-black text-zinc-500 uppercase tracking-widest block mb-2">Descrição</label>
                <textarea
                  value={editSeriesForm.description}
                  onChange={e => setEditSeriesForm(f => ({ ...f, description: e.target.value }))}
                  rows={4}
                  className="w-full bg-black/5 dark:bg-white/5 border border-[var(--border-color)] rounded-2xl px-4 py-3 text-[var(--text-color)] text-sm font-bold outline-none focus:border-rose-500 transition-colors resize-none"
                />
                <p className="text-[10px] text-zinc-600 font-bold mt-1">Ao salvar, as traduções (EN/ES/ZH) do gênero e da descrição são refeitas automaticamente.</p>
              </div>
              <div>
                <label className="text-[10px] font-black text-zinc-500 uppercase tracking-widest block mb-2">Canal / Ilustrador (royalties)</label>
                <select
                  value={editSeriesForm.channelId}
                  onChange={e => setEditSeriesForm(f => ({ ...f, channelId: e.target.value }))}
                  className="w-full bg-black/5 dark:bg-zinc-900 border border-[var(--border-color)] rounded-2xl px-4 py-3 text-[var(--text-color)] text-sm font-bold outline-none focus:border-rose-500"
                >
                  <option value="" className="bg-zinc-900 text-white">Sem canal (fora do rateio)</option>
                  {channels.map(ch => <option key={ch._id} value={ch._id} className="bg-zinc-900 text-white">{ch.name}</option>)}
                </select>
              </div>
              <div>
                <label className="text-[10px] font-black text-zinc-500 uppercase tracking-widest block mb-2">Dia de lançamento</label>
                <select
                  value={editSeriesForm.releaseDay === null ? '' : String(editSeriesForm.releaseDay)}
                  onChange={e => setEditSeriesForm(f => ({ ...f, releaseDay: e.target.value === '' ? null : Number(e.target.value) }))}
                  className="w-full bg-black/5 dark:bg-zinc-900 border border-[var(--border-color)] rounded-2xl px-4 py-3 text-[var(--text-color)] text-sm font-bold outline-none focus:border-rose-500"
                >
                  <option value="" className="bg-zinc-900 text-white">Nenhum (fora da agenda)</option>
                  {RELEASE_DAYS.map(d => <option key={d.value} value={d.value} className="bg-zinc-900 text-white">{d.label}</option>)}
                </select>
              </div>
              <TagsChipInput value={editSeriesForm.tags} onChange={tags => setEditSeriesForm(f => ({ ...f, tags }))} />

              <div>
                <label className="text-[10px] font-black text-zinc-500 uppercase tracking-widest block mb-2">Classificação etária</label>
                <select
                  value={editSeriesForm.content_rating}
                  onChange={e => setEditSeriesForm(f => ({ ...f, content_rating: e.target.value as any }))}
                  className="w-full bg-black/5 dark:bg-zinc-900 border border-[var(--border-color)] rounded-2xl px-4 py-3 text-[var(--text-color)] text-sm font-bold outline-none focus:border-rose-500"
                >
                  {CONTENT_RATINGS.map(r => <option key={r.value} value={r.value} className="bg-zinc-900 text-white">{r.label}</option>)}
                </select>
              </div>

              <label className="flex items-center gap-3 cursor-pointer">
                <input type="checkbox" checked={editSeriesForm.isPremium} onChange={e => setEditSeriesForm(f => ({ ...f, isPremium: e.target.checked }))} className="w-4 h-4 accent-rose-500" />
                <span className="text-sm font-bold text-[var(--text-color)]">Conteúdo Premium</span>
              </label>

              {/* Bilhete de Cinema (Fase 7, frente C): compra avulsa da obra fechada, só no site. */}
              <fieldset className="rounded-2xl border border-white/10 p-4 space-y-3">
                <legend className="px-2 text-[10px] font-black text-zinc-500 uppercase tracking-widest">Bilhete de Cinema</legend>
                <label className="flex items-center gap-3 cursor-pointer">
                  <input type="checkbox" data-testid="serie-fechada" checked={editSeriesForm.isFechada} onChange={e => setEditSeriesForm(f => ({ ...f, isFechada: e.target.checked }))} className="w-4 h-4 accent-rose-500" />
                  <span className="text-sm font-bold text-[var(--text-color)]">Obra fechada (completa)</span>
                </label>
                <FormField label="Preço do bilhete em reais, ex: 6,50 (vazio = não vende)" value={editSeriesForm.bilhetePreco} onChange={v => setEditSeriesForm(f => ({ ...f, bilhetePreco: v }))} />
                <label className="flex items-center gap-3 cursor-pointer">
                  <input type="checkbox" data-testid="serie-original" checked={editSeriesForm.isOriginal} onChange={e => setEditSeriesForm(f => ({ ...f, isOriginal: e.target.checked, licencaAte: e.target.checked ? '' : f.licencaAte }))} className="w-4 h-4 accent-rose-500" />
                  <span className="text-sm font-bold text-[var(--text-color)]">Selo Lorflux Original (não sai do catálogo)</span>
                </label>
                {!editSeriesForm.isOriginal && (
                  <div>
                    <label className="block text-[10px] font-black text-zinc-500 uppercase tracking-widest mb-1">Obra licenciada: sai do catálogo em</label>
                    <input
                      type="date"
                      data-testid="serie-licenca-ate"
                      value={editSeriesForm.licencaAte}
                      onChange={e => setEditSeriesForm(f => ({ ...f, licencaAte: e.target.value }))}
                      className="w-full bg-black/5 dark:bg-zinc-900 border border-[var(--border-color)] rounded-2xl px-4 py-3 text-[var(--text-color)] text-sm font-bold outline-none focus:border-rose-500"
                    />
                    <p className="text-[11px] text-zinc-500 mt-1">15 dias antes, quem comprou o bilhete é avisado por e-mail. A obra só sai do ar quando você despublicar.</p>
                  </div>
                )}
              </fieldset>
              {editSeriesMsg && <p className={`text-sm font-bold text-center ${editSeriesMsg.includes('Erro') ? 'text-rose-500' : 'text-green-400'}`}>{editSeriesMsg}</p>}
              <button type="submit" disabled={savingSeries || !editSeriesForm.title || !editSeriesForm.genre}
                className="w-full py-4 bg-rose-600 text-white font-black rounded-2xl hover:bg-rose-500 transition-all disabled:opacity-50 disabled:cursor-not-allowed">
                {savingSeries ? 'Salvando...' : 'SALVAR ALTERAÇÕES'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Modal — Editar Episódio (título/descrição) */}
      {editingEpisode && (
        <div className="fixed inset-0 z-[3000] bg-black/80 backdrop-blur-xl flex items-center justify-center p-3 sm:p-6">
          <div className="bg-[var(--card-bg)] rounded-[2.5rem] border border-[var(--border-color)] p-5 sm:p-10 w-full max-w-lg">
            <div className="flex items-center justify-between mb-8">
              <h3 className="text-2xl font-black tracking-tighter">Editar Episódio</h3>
              <button onClick={() => setEditingEpisode(null)} className="text-zinc-500 hover:text-white transition-all"><X size={24} /></button>
            </div>
            <form onSubmit={handleSaveEpisodeEdit} className="space-y-4">
              <FormField label="Título *" value={editEpisodeForm.title} onChange={v => setEditEpisodeForm(f => ({ ...f, title: v }))} required />
              <div>
                <label className="text-[10px] font-black text-zinc-500 uppercase tracking-widest block mb-2">Descrição</label>
                <textarea
                  value={editEpisodeForm.description}
                  onChange={e => setEditEpisodeForm(f => ({ ...f, description: e.target.value }))}
                  rows={3}
                  className="w-full bg-black/5 dark:bg-white/5 border border-[var(--border-color)] rounded-2xl px-4 py-3 text-[var(--text-color)] text-sm font-bold outline-none focus:border-rose-500 transition-colors resize-none"
                />
                <p className="text-[10px] text-zinc-600 font-bold mt-1">A tradução da descrição é refeita automaticamente ao salvar.</p>
              </div>
              <label className="flex items-center gap-3 cursor-pointer">
                <input type="checkbox" checked={editEpisodeForm.isPremium} onChange={e => setEditEpisodeForm(f => ({ ...f, isPremium: e.target.checked }))} className="w-4 h-4 accent-rose-500" />
                <span className="text-sm font-bold text-[var(--text-color)]">Episódio Premium</span>
              </label>
              {editEpisodeMsg && <p className={`text-sm font-bold text-center ${editEpisodeMsg.includes('Erro') ? 'text-rose-500' : 'text-green-400'}`}>{editEpisodeMsg}</p>}
              <button type="submit" disabled={savingEpisode || !editEpisodeForm.title}
                className="w-full py-4 bg-rose-600 text-white font-black rounded-2xl hover:bg-rose-500 transition-all disabled:opacity-50 disabled:cursor-not-allowed">
                {savingEpisode ? 'Salvando...' : 'SALVAR ALTERAÇÕES'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Modal — Novo/Editar Anúncio */}
      {showAdModal && (
        <div className="fixed inset-0 z-[3000] bg-black/80 backdrop-blur-xl flex items-center justify-center p-3 sm:p-6">
          <div className="bg-[var(--card-bg)] rounded-[2.5rem] border border-[var(--border-color)] p-5 sm:p-10 w-full max-w-lg max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-8">
              <h3 className="text-2xl font-black tracking-tighter">{editingAd ? 'Editar Anúncio' : 'Novo Anúncio'}</h3>
              <button type="button" aria-label="Fechar" onClick={fecharModalAnuncio} className="text-zinc-500 hover:text-white transition-all"><X size={24} /></button>
            </div>
            <form onSubmit={handleSaveAd} className="space-y-4">
              <FormField label="Título *" value={adForm.title} onChange={v => setAdForm(f => ({ ...f, title: v }))} required />

              <EscolhaDoFormato valor={adForm.formato} onMudar={aoMudarFormato} />

              {/* Upload de imagem */}
              <div>
                <label className="text-[10px] font-black text-zinc-500 uppercase tracking-widest block mb-2">{adForm.video_id ? 'Imagem do Anúncio (opcional com vídeo)' : 'Imagem do Anúncio *'}</label>
                <input ref={adImageFileRef} type="file" accept="image/*" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) handleAdImageUpload(f); e.target.value = ''; }} />
                <div
                  onClick={() => adImageFileRef.current?.click()}
                  onDragOver={e => e.preventDefault()}
                  onDrop={e => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) handleAdImageUpload(f); }}
                  className="relative border-2 border-dashed border-white/10 rounded-2xl overflow-hidden cursor-pointer hover:border-rose-500/50 transition-colors"
                  style={{ minHeight: 120 }}
                >
                  {adForm.image_url && adForm.formato ? (
                    <PreviaDoAnuncio formato={adForm.formato} imagem={adForm.image_url} titulo={adForm.title} anunciante={adForm.advertiser} link={adForm.destino ? 'lorflux' : adForm.link_url} />
                  ) : adForm.image_url ? (
                    <img src={adForm.image_url} alt="preview" className="w-full max-h-48 object-contain bg-black/30" />
                  ) : (
                    <div className="flex flex-col items-center justify-center py-8 text-zinc-500">
                      <ImagePlus size={28} className="mb-2" />
                      <span className="text-xs font-bold">{uploadingAdImage ? 'Enviando...' : 'Clique ou arraste a imagem aqui'}</span>
                    </div>
                  )}
                  {uploadingAdImage && (
                    <div className="absolute inset-0 bg-black/60 flex items-center justify-center">
                      <span className="text-white text-xs font-black animate-pulse">ENVIANDO...</span>
                    </div>
                  )}
                  {/* Com a prévia do formato, o convite fica na legenda: aqui cobriria o aviso. */}
                  {adForm.image_url && !adForm.formato && !uploadingAdImage && (
                    <div className="absolute bottom-2 right-2 bg-black/60 rounded-lg px-2 py-1 text-[10px] text-zinc-300 font-bold">Clique para trocar</div>
                  )}
                </div>
                {/* URL manual como alternativa */}
                <input
                  type="url"
                  placeholder="Ou cole uma URL de imagem..."
                  value={adForm.image_url}
                  onChange={e => setAdForm(f => ({ ...f, image_url: e.target.value }))}
                  className="mt-2 w-full bg-white/5 border border-[var(--border-color)] rounded-xl px-3 py-2 text-xs font-mono text-zinc-400 outline-none focus:border-rose-500 transition-colors"
                />
              </div>
              {/* Fase 8, item 2: vídeo enviado no cadastro (até 10 s, 9:16, até 50 MB), só na tela cheia.
                  videoNoAr: o anúncio salvo já toca um vídeo (o enviado, pronto, ou o endereço antigo); a troca espera o novo ficar pronto. */}
              {adForm.formato !== 'banner' && (
                <VideoDoAnuncio
                  key={editingAd ? (editingAd._id || editingAd.id) : 'novo'}
                  salvo={editingAd?.video ?? null}
                  videoNoAr={editingAd?.video?.estado === 'pronto' || (!!editingAd && !editingAd.video_id && !!editingAd.video_url)}
                  onMudar={aoMudarVideoDoAnuncio}
                />
              )}
              {adForm.formato === 'banner' && (videoSalvoDoAnuncio.current || adForm.video_url) && (
                <p role="alert" data-testid="anuncio-banner-tira-video" className="text-xs text-amber-400 font-bold">O Banner de Feed não toca vídeo: ao salvar, o vídeo deste anúncio é apagado.</p>
              )}
              {adForm.video_id && !adForm.image_url && (
                <p className="text-[10px] text-zinc-500 font-bold">Sem imagem, a capa é um quadro do próprio vídeo.</p>
              )}
              {adForm.video_id && adForm.image_url && (
                <p className="text-[10px] text-zinc-600 font-bold">A imagem vira a capa do vídeo.</p>
              )}
              {adForm.formato !== 'banner' && !adForm.video_id && adForm.video_url && (
                <div className="flex items-center gap-2 text-[10px] text-zinc-500 font-bold">
                  <span className="truncate">Vídeo por endereço (cadastro antigo): <span className="font-mono">{adForm.video_url}</span></span>
                  <button type="button" onClick={() => setAdForm(f => ({ ...f, video_url: '' }))} className="shrink-0 text-rose-500 hover:text-rose-400 uppercase tracking-widest">Tirar</button>
                </div>
              )}
              {/* Projeto 805968: o "+" abre a busca das obras da Lorflux; o link de fora continua para anunciante externo. */}
              <div>
                <label htmlFor="anuncio-url-destino" className="text-[10px] font-black text-zinc-500 uppercase tracking-widest block mb-2">URL de Destino (link)</label>
                {adForm.destino ? (
                  <div data-testid="anuncio-destino-escolhido" className="flex items-center gap-2 bg-rose-500/10 border border-rose-500/30 rounded-2xl px-4 py-3">
                    <BookOpen size={16} className="text-rose-400 shrink-0" />
                    <span className="flex-1 min-w-0 text-sm font-bold">
                      <span className="block text-[10px] font-black text-zinc-500 uppercase tracking-widest">Abre na Lorflux</span>
                      <span className="block truncate">{adForm.destino.obraTitulo}{adForm.destino.capituloRotulo ? ` · ${adForm.destino.capituloRotulo}` : ' · obra inteira'}</span>
                    </span>
                    <button type="button" onClick={() => setSeletorDeObraAberto(true)} className="shrink-0 text-[10px] font-black text-zinc-400 hover:text-white uppercase tracking-widest">Trocar</button>
                    <button type="button" onClick={() => setAdForm(f => ({ ...f, destino: null }))} className="shrink-0 text-[10px] font-black text-rose-500 hover:text-rose-400 uppercase tracking-widest">Tirar</button>
                  </div>
                ) : (
                  <div className="flex items-stretch gap-2">
                    <input
                      id="anuncio-url-destino"
                      type="text"
                      value={adForm.link_url}
                      onChange={e => setAdForm(f => ({ ...f, link_url: e.target.value }))}
                      placeholder="https://... (anunciante de fora)"
                      className="flex-1 min-w-0 bg-black/5 dark:bg-white/5 border border-[var(--border-color)] rounded-2xl px-4 py-3 text-[var(--text-color)] text-sm font-bold outline-none focus:border-rose-500 transition-colors"
                    />
                    <button type="button" onClick={() => setSeletorDeObraAberto(true)} aria-label="Escolher obra ou capítulo da Lorflux" title="Escolher obra ou capítulo da Lorflux" className="shrink-0 px-4 rounded-2xl bg-rose-600 text-white hover:bg-rose-500 transition-colors"><Plus size={18} /></button>
                  </div>
                )}
                {adForm.destino?.aviso && <p className="text-[11px] text-amber-400 font-bold mt-1">{adForm.destino.aviso}</p>}
                {!adForm.destino && <p className="text-[10px] text-zinc-600 font-bold mt-1">O "+" escolhe uma obra ou capítulo da Lorflux: quem clicar continua na plataforma.</p>}
              </div>
              {seletorDeObraAberto && (
                <SeletorObraAnuncio
                  onFechar={() => setSeletorDeObraAberto(false)}
                  onEscolher={d => { setAdForm(f => ({ ...f, destino: d, link_url: '' })); setSeletorDeObraAberto(false); }}
                />
              )}
              <div>
                <label className="text-[10px] font-black text-zinc-500 uppercase tracking-widest block mb-2">Tipo</label>
                <select
                  aria-label="Tipo de anúncio"
                  value={adForm.tipo}
                  onChange={e => setAdForm(f => ({ ...f, tipo: e.target.value as 'terceiro' | 'promocao' }))}
                  className="w-full bg-black/5 dark:bg-white/5 border border-[var(--border-color)] rounded-2xl px-4 py-3 text-[var(--text-color)] text-sm font-bold outline-none focus:border-rose-500"
                >
                  <option value="terceiro">Anúncio de terceiros (anunciante paga)</option>
                  <option value="promocao">Promoção das produções da Lorflux</option>
                </select>
              </div>
              <FormField label="Anunciante" value={adForm.advertiser} onChange={v => setAdForm(f => ({ ...f, advertiser: v }))} />
              <div className="grid grid-cols-1 min-[400px]:grid-cols-2 gap-4">
                <div>
                  <label className="text-[10px] font-black text-zinc-500 uppercase tracking-widest block mb-2">Início</label>
                  <input type="date" value={adForm.startsAt} onChange={e => setAdForm(f => ({ ...f, startsAt: e.target.value }))}
                    className="w-full bg-black/5 dark:bg-white/5 border border-[var(--border-color)] rounded-2xl px-4 py-3 text-[var(--text-color)] text-sm font-bold outline-none focus:border-rose-500 transition-colors" />
                </div>
                <div>
                  <label className="text-[10px] font-black text-zinc-500 uppercase tracking-widest block mb-2">Fim</label>
                  <input type="date" value={adForm.endsAt} onChange={e => setAdForm(f => ({ ...f, endsAt: e.target.value }))}
                    className="w-full bg-black/5 dark:bg-white/5 border border-[var(--border-color)] rounded-2xl px-4 py-3 text-[var(--text-color)] text-sm font-bold outline-none focus:border-rose-500 transition-colors" />
                </div>
              </div>
              {adMsg && <p className={`text-sm font-bold text-center ${adMsg.includes('Erro') ? 'text-rose-500' : 'text-green-400'}`}>{adMsg}</p>}
              <button type="submit" disabled={savingAd || videoDoAnuncioOcupado || !adForm.title || !adForm.formato || (!adForm.image_url && !adForm.video_id)}
                className="w-full py-4 bg-rose-600 text-white font-black rounded-2xl hover:bg-rose-500 transition-all disabled:opacity-50 disabled:cursor-not-allowed">
                {savingAd ? 'Salvando...' : editingAd ? 'SALVAR ALTERAÇÕES' : 'CRIAR ANÚNCIO'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

// `badgeDestaque` (Fase 5 Bloco 3): há caso GRAVE na contagem — anel de
// destaque para a prioridade máxima do Vin não se perder num número igual ao
// das outras abas. `badgeTitle` é o detalhe em texto (tooltip/leitor de tela).
const SidebarLink = ({ active, onClick, icon, label, badge, badgeDestaque, badgeTitle }: any) => (
  <button onClick={onClick} title={badgeTitle} className={`shrink-0 whitespace-nowrap md:w-full flex items-center gap-2 md:gap-4 p-3 md:p-4 rounded-2xl transition-all font-bold text-sm ${active ? 'bg-rose-600 text-white' : 'text-zinc-500 hover:bg-white/5'}`}>
    {icon} {label}
    {!!badge && (
      <span className={`ml-auto text-[10px] font-black px-2 py-0.5 rounded-full ${badgeDestaque ? 'bg-rose-600 text-white ring-2 ring-amber-400' : active ? 'bg-white text-rose-600' : 'bg-rose-600 text-white'}`}>
        {badge}
      </span>
    )}
  </button>
);

const StatCard = ({ label, value, icon }: any) => (
  <div className="bg-[var(--card-bg)] p-8 rounded-[2rem] border border-[var(--border-color)]">
    <div className="w-10 h-10 bg-rose-500/10 rounded-xl flex items-center justify-center mb-6 text-rose-500">{icon}</div>
    <div className="text-3xl font-black text-[var(--text-color)]">{value}</div>
    <div className="text-[10px] font-black text-zinc-500 uppercase mt-2 tracking-widest">{label}</div>
  </div>
);

// Tags internas do algoritmo de recomendação (Bloco 4) — nunca exibidas ao
// leitor (genre segue sendo o rótulo visível). Fase 5 Bloco 2, Task 6: virou
// SELETOR FECHADO — 19 chips do vocabulário (utils/tagsVocabulario.json,
// rótulo PT — admin é PT fixo), clique liga/desliga, máx 8 (chips extras
// desabilitados ao atingir o teto), contador n/8, SEM input livre e SEM o
// aviso de "mínimo 5" (o mínimo foi revogado — spec rev.3, "Cardinalidade ×
// algoritmo"). Mesmo componente usado no criar/editar série do admin E na
// Fila de Aprovação (AprovacoesPanel.tsx).
const TAGS_MAXIMO = 8;

export const TagsChipInput = ({ value, onChange }: { value: string[]; onChange: (tags: string[]) => void }) => {
  const toggleTag = (slug: string) => {
    if (value.includes(slug)) {
      onChange(value.filter(t => t !== slug));
      return;
    }
    if (value.length >= TAGS_MAXIMO) return;
    onChange([...value, slug]);
  };

  return (
    <div>
      <label className="text-[10px] font-black text-zinc-500 uppercase tracking-widest block mb-2">Tags (vocabulário fechado, até 8)</label>
      <div className="w-full bg-black/5 dark:bg-white/5 border border-[var(--border-color)] rounded-2xl px-3 py-3 flex flex-wrap gap-2">
        {TAGS_VOCABULARIO.map(({ slug, rotuloPt }) => {
          const selecionada = value.includes(slug);
          const desabilitada = !selecionada && value.length >= TAGS_MAXIMO;
          return (
            <button
              key={slug}
              type="button"
              aria-pressed={selecionada}
              disabled={desabilitada}
              onClick={() => toggleTag(slug)}
              className={`px-3 py-1.5 rounded-full text-xs font-bold transition-colors ${selecionada ? 'bg-rose-600 text-white' : 'bg-black/5 dark:bg-white/10 text-zinc-500 dark:text-zinc-400 hover:bg-black/10 dark:hover:bg-white/20'} disabled:opacity-30 disabled:cursor-not-allowed`}
            >
              {rotuloPt}
            </button>
          );
        })}
      </div>
      <p className="text-[10px] text-zinc-600 font-bold mt-1">{value.length}/{TAGS_MAXIMO}</p>
    </div>
  );
};

/**
 * Destino salvo do anúncio (obra_id, capitulo_id e os nomes que a lista do
 * admin traz em `destino_rotulo`) no formato do formulário. Capítulo apagado
 * depois de escolhido: o anúncio já abre a obra; o aviso diz isso.
 */
function destinoDoAnuncioSalvo(ad: any): (DestinoEscolhido & { aviso?: string }) | null {
  if (!ad?.obra_id) return null;
  // O capítulo salvo vem do PRÓPRIO anúncio (capitulo_id), nunca do rótulo:
  // rótulo faltando não pode virar "capítulo apagado" nem tirar o capítulo.
  const r = ad.destino_rotulo;
  const cap = r?.capitulo ?? null;
  const capituloId = ad.capitulo_id ? String(ad.capitulo_id) : null;
  const avisos: string[] = [];
  if (r && !r.obra) avisos.push('A obra deste anúncio foi apagada: ele leva ao catálogo. Escolha outra obra ou tire.');
  else if (r && !r.obraPublicada) avisos.push('A obra não está publicada: enquanto não for, o anúncio leva ao catálogo.');
  if (r && r.obra && capituloId && !cap) avisos.push('O capítulo escolhido foi apagado: o anúncio abre a obra inteira.');
  else if (cap && !cap.publicado) avisos.push('O capítulo não está publicado: enquanto não for, o anúncio abre a obra.');
  return {
    obraId: String(ad.obra_id),
    obraTitulo: r ? (r.obra ?? 'Obra apagada') : 'Obra escolhida',
    capituloId,
    capituloRotulo: cap ? rotuloDoCapitulo(cap) : capituloId ? (r ? 'Capítulo apagado' : 'Capítulo escolhido') : null,
    ...(avisos.length ? { aviso: avisos.join(' ') } : {}),
  };
}

const FormField = ({ label, value, onChange, required = false }: { label: string; value: string; onChange: (v: string) => void; required?: boolean }) => (
  <div>
    <label className="text-[10px] font-black text-zinc-500 uppercase tracking-widest block mb-2">{label}</label>
    <input
      type="text"
      value={value}
      onChange={e => onChange(e.target.value)}
      required={required}
      className="w-full bg-black/5 dark:bg-white/5 border border-[var(--border-color)] rounded-2xl px-4 py-3 text-[var(--text-color)] text-sm font-bold outline-none focus:border-rose-500 transition-colors"
    />
  </div>
);


export default AdminDashboard;
