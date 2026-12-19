
export interface User {
  id: string;
  email: string;
  nome: string;
  avatar?: string;
  isPremium: boolean;
  premiumExpiresAt?: string;
  role: 'user' | 'admin';
  provider: 'local' | 'google' | 'microsoft';
  criadoEm: string;
  followingChannelIds: number[];
}

export interface Video {
  id: string;
  // id da série/obra a que o episódio pertence — usado para gravar o
  // progresso de leitura (Fase 4). `id` acima já é o id do episódio, então
  // isso precisa vir num campo à parte (ver App.tsx, onde é preenchido).
  seriesId?: string;
  titulo: string;
  categoria: string;
  descricao: string;
  duracao: number;
  arquivoUrl: string;
  bunnyVideoId?: string;
  thumbnailUrl: string;
  isPremium: boolean;
  criadoEm: string;
  type: 'hqcine' | 'vcine';
  order_index?: number;
  hlsAudioLabels?: string[];
  // Fase 7, frente B, item 1: idiomas em que o episódio tem legenda (o texto
  // vem de GET /api/midia-idioma/episodios/:id/legendas/:idioma).
  legendas?: string[];
  // Veio da LISTA de episódios: o servidor já disse que este viewer não pode
  // assistir e mandou o item sem mídia (utils/videoDoEpisodio.ts).
  bloqueio?: { motivo: 'login_necessario' | 'assinatura_necessaria'; obra?: { title?: string; cover_image?: string; bilhete?: { seriesId: string; priceCents: number } } };
}

export interface Webtoon {
  id: string;
  episodeId?: string;
  // id da série/obra a que o episódio pertence — usado para gravar o
  // progresso de leitura (Fase 4). Ver nota em Video.seriesId acima: `id`
  // aqui já é tratado como id de episódio em vários pontos do app.
  seriesId?: string;
  titulo: string;
  categoria: string;
  descricao: string;
  numeroPaineis: number;
  isPremium: boolean;
  thumbnailUrl: string;
  criadoEm: string;
  order_index?: number;
}

export enum ViewMode {
  AUTH = 'AUTH',
  HQCINE = 'HQCINE',
  VCINE = 'VCINE',
  HIQUA = 'HIQUA',
  PLAYER = 'PLAYER',
  READER = 'READER',
  PROFILE = 'PROFILE',
  FAVORITES = 'FAVORITES',
  // Projeto 806283: coleções de obras e capítulos. COLECAO é a tela pública (link
  // /colecao/<id>); MINHAS_COLECOES, a lista de quem está logado (a partir da Conta).
  COLECAO = 'COLECAO',
  MINHAS_COLECOES = 'MINHAS_COLECOES',
  // Portal do Ilustrador (Fase 5 Bloco 1) — só alcançável a partir do cartão
  // "Meu Estúdio" na Conta, e só para quem é dono de canal.
  PORTAL_ESTUDIO = 'PORTAL_ESTUDIO',
  ADMIN_DASHBOARD = 'ADMIN_DASHBOARD',
  ADMIN_USERS = 'ADMIN_USERS',
  ADMIN_CONTENT = 'ADMIN_CONTENT',
  ADMIN_PAYMENTS = 'ADMIN_PAYMENTS',
  ADMIN_ADS = 'ADMIN_ADS',
  ADMIN_SETTINGS = 'ADMIN_SETTINGS',
  ADMIN_ROYALTIES = 'ADMIN_ROYALTIES',
  // Fase 5 Bloco 1, Task 10: Fila de Aprovação (portal do ilustrador) e
  // gerenciamento de canais (e-mail do dono/desativar/mensagens).
  ADMIN_APROVACOES = 'ADMIN_APROVACOES',
  ADMIN_CANAIS = 'ADMIN_CANAIS',
  // Fase 5 Bloco 3, Task 7: Fila de Revisão da curadoria (CuradoriaPanel).
  ADMIN_CURADORIA = 'ADMIN_CURADORIA',
  // Projeto 806283: moderação das coleções (tirar capa imprópria ou a coleção).
  ADMIN_COLECOES = 'ADMIN_COLECOES'
}

export interface AdminStats {
  totalUsers: number;
  premiumUsers: number;
  totalVideos: number;
  totalWebtoons: number;
  estimatedRevenue: number;
  activeAds?: number;
}

// Fix: Export missing Channel type
export interface Channel {
  id: number;
  name: string;
  handle: string;
  avatar: string;
  banner: string;
  description: string;
  followerCount: number;
  isMonetized: boolean;
}

// Fix: Export missing Episode type
export interface Episode {
  _id?: string;
  id: number;
  channelId?: number;
  episode_number: number;
  title: string;
  description: string;
  video_url: string;
  bunnyVideoId?: string;
  duration: number;
  thumbnail: string;
  isPremium?: boolean;
  likes?: number;
  comments?: number;
  series_title?: string;
  status?: string;
  hlsAudioLabels?: string[];
}

// Fix: Export missing Ad type
export interface Ad {
  id: number | string;
  advertiserId: string;
  title: string;
  video_url: string;
  duration: number;
  views: number;
  maxViews: number;
  active: boolean;
  format: 'H.264' | 'H.265';
  resolution: string;
}

// Fix: Export missing Lesson type
export interface Lesson {
  id: number;
  channelId: number;
  title: string;
  description: string;
  category: string;
  videoUrl: string;
  duration: number;
  thumbnail: string;
  date: string;
  likes: number;
}

// Fix: Export missing Comic type
export interface Comic {
  id: number;
  channelId: number;
  title: string;
  author: string;
  description: string;
  thumbnail: string;
  panels: string[];
  likes: number;
  comments: number;
}

// Fix: Export missing Series type
export interface Series {
  _id: string;
  title: string;
  genre: string;
  description: string;
  cover_image: string;
  isPremium: boolean;
  content_type?: string;
  order_index?: number;
  // Canal/ilustrador dono da obra (Fase 3; nome clicável no modal de
  // detalhe abre CanalPublico — Fase 5 Bloco 1, Task 10). Ausente em obras
  // sem canal vinculado.
  channelId?: string;
  // Fase 7, frente B: capa por idioma (sem a do idioma vale `cover_image`).
  coverByLang?: Partial<Record<'pt' | 'en' | 'es' | 'zh', string>>;
  // Fase 7, frente C (Bilhete de Cinema).
  isOriginal?: boolean;
  isFechada?: boolean;
  bilhetePrecoCents?: number | null;
  licencaAte?: string | null;
}

// Fix: Export missing Chapter type
export interface Chapter {
  id: number;
  series_id: number;
  chapter_number: number;
  title: string;
}

// Fix: Export missing Panel type
export interface Panel {
  id: string | number;
  webtoonId?: string;
  ordem?: number;
  imagemUrl?: string; // used in WebtoonReader
  image_url?: string; // used in HQCineHome
  largura?: number;
  altura?: number;
}
