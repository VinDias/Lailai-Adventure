
import API_URL from '../config/api';
import { getAnonymousId } from '../utils/anonymousId';
import { escolherAnuncio, cabeNoLugar } from '../utils/escolherAnuncio';
import type { LugarDoAnuncio } from '../utils/escolherAnuncio';
import { estaNoAppAndroid } from '../utils/appAndroid';

/** Edição de um episódio publicado, sem os painéis (services/revisaoEpisodioService.js `resumo`). */
/** Resposta de DELETE /api/portal/episodios/:id e /series/:id. */
/** Projeto 806283: coleção de obras e capítulos (routes/colecoes.js). */
export interface ColecaoResumo {
  _id: string;
  title: string;
  description: string;
  cover_image: string;
  total: number;
}

export type ItemDaColecao =
  | {
      _id: string;
      tipo: 'obra' | 'capitulo';
      seriesId: string;
      contentType: string;
      obra: { title: string; cover_image: string };
      capitulo: { _id: string; title: string; numero: number; capa: string } | null;
      /** Obra ou capítulo pago: abrir segue a regra de sempre (assinatura ou Bilhete). */
      pago: boolean;
      indisponivel?: undefined;
    }
  // Só o dono recebe: a obra ou o capítulo saiu do ar (apagado, despublicado ou escondido para ele).
  | { _id: string; tipo: 'obra' | 'capitulo'; indisponivel: true };

export interface ColecaoCompleta {
  _id: string;
  title: string;
  description: string;
  cover_image: string;
  /** Instante da última alteração: vai no link compartilhado como ?v= (o cartão das redes é guardado por endereço). */
  versao?: string;
  criador: { nome: string; avatar: string };
  ehDono: boolean;
  itens: ItemDaColecao[];
}

export interface ExclusaoDoAutor {
  excluido: boolean;
  estado: string;
  episodios?: number;
  arquivosApagados: number;
  naoApagados: string[];
  videosApagados: number;
  videosNaoApagados: string[];
}

export interface RevisaoResumo {
  episodeId: string;
  status: 'editando' | 'enviada';
  submittedAt: string | null;
  totalPaineis: number;
  devolucao: { motivo: string; em: string } | null;
  updatedAt?: string | null;
}

/**
 * Edição de obra no ar ou de capítulo de vídeo no ar, à espera de aprovação
 * (Fase 8, item 1; services/edicaoPublicadaService.js `resumo`). Campo
 * ausente em `mudancas` = sem mudança; capa por idioma '' = remover.
 */
export interface EdicaoResumo {
  alvo: 'obra' | 'episodio';
  id: string;
  seriesId: string;
  status: 'editando' | 'enviada';
  submittedAt: string | null;
  devolucao: { motivo: string; em: string } | null;
  mudancas: {
    title?: string;
    description?: string;
    capa?: string;
    capas: Partial<Record<'pt' | 'en' | 'es' | 'zh', string>>;
    legendas: Partial<Record<'pt' | 'en' | 'es' | 'zh', { url?: string; bytes?: number | null; remover?: boolean }>>;
  };
  total: number;
  updatedAt?: string | null;
}

/** Estado do vídeo que o autor enviou (services/videoAutorService.js `resumo`). */
export interface EstadoVideoEpisodio {
  estado: 'sem-video' | 'enviando' | 'processando' | 'pronto' | 'erro';
  videoId: string | null;
  atualizadoEm: string | null;
  pronto: boolean;
}

/** Vídeo do anúncio enviado no cadastro (services/anuncioVideoService.js `resumo`). */
export interface EstadoVideoAnuncio {
  videoId: string;
  estado: 'enviando' | 'processando' | 'pronto' | 'recusado' | 'erro';
  motivo: string | null;
  duracao: number | null;
  largura: number | null;
  altura: number | null;
  pronto: boolean;
  /** Prévia assinada, quando pronto. */
  video_url?: string | null;
  capa_url?: string | null;
}

/** Autorização de curta duração para o envio TUS direto ao Bunny Stream. */
export interface AutorizacaoEnvioVideo {
  videoId: string;
  libraryId: string;
  endpoint: string;
  assinatura: string;
  expira: number;
  validadeSegundos: number;
  tamanhoMaximo: number;
}

/** GET /api/envio-episodio/config (services/envioEpisodioService.js). */
export interface EnvioConfig {
  limitePaineis: number;
  limiteBytes: number;
  alturaMaxima: number;
  tamanhoMaximoParte: number;
  arquivosPorParte: number;
}

/** Um arquivo a subir, com o recorte que o navegador faz antes. */
export interface RecorteEnvio {
  chave: string;
  indice: number;
  tipo: 'pagina' | 'balao' | 'capa';
  idioma?: 'pt' | 'en' | 'es' | 'zh';
  y: number | null;
  altura: number | null;
  largura: number | null;
}

export interface EnvioIniciado {
  envioId: string;
  totalPaineis: number;
  totalPaginas: number;
  totalBytes: number;
  limiteBytes: number;
  limitePaineis: number;
  arquivos: RecorteEnvio[];
}

// Formato de PushSubscription.toJSON() (Web Push API) — o que POST /me/push/subscribe espera.
export interface PushSubscriptionPayload {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  expirationTime?: number | null;
}

// Item de GET /api/content/agenda — ver routes/content.js.
export interface AgendaItem {
  _id: string;
  title: string;
  cover_image?: string;
  content_type?: string;
  releaseDay: number;
}

// Mensagens FIXAS de middlewares/verifyToken.js — as ÚNICAS duas formas de
// um 401 significar "sessão", nunca "negócio" (PIN/senha errados). Usado só
// pelas rotas com `retryAuthOn401=false` (Fase 5 Bloco 2, Task 7, fix round
// MÉDIA 2) para não confundir accessToken expirado com PIN incorreto — ver
// comentário de `request()` abaixo.
const SESSION_401_MESSAGES = ['Token inválido.', 'Acesso negado. Token não fornecido.'];

export type TipoMidiaIdioma = 'legenda' | 'capaEpisodio' | 'capaObra';

class ApiService {
  private static instance: ApiService;
  private accessToken: string | null = null;
  private refreshTokenValue: string | null = null;
  public isOffline: boolean = false;
  private onStatusChange: ((offline: boolean) => void) | null = null;
  private onAuthExpired: (() => void) | null = null;

  public static getInstance() {
    if (!ApiService.instance) ApiService.instance = new ApiService();
    return ApiService.instance;
  }

  public setStatusCallback(callback: (offline: boolean) => void) {
    this.onStatusChange = callback;
  }

  public setAuthExpiredCallback(callback: () => void) {
    this.onAuthExpired = callback;
  }

  /**
   * Envio autenticado que NÃO passa pelo `request()`: multipart (o browser
   * precisa montar o Content-Type com o boundary do FormData) e downloads
   * (blob). Em 401 renova o accessToken e repete UMA vez, igual ao
   * `request()`. Sem isso, o accessToken de 15 minutos (server.js) expirava
   * no meio de uma sessão de upload e o painel só voltava a funcionar depois
   * de um F5 — relato do cliente em 17/09/2026: "quando se faz uns 3 uploads
   * ele dá erro, é preciso fazer um refresh". O F5 "consertava" porque o
   * bootstrap da sessão renova o token pelo cookie de refresh.
   */
  private async fetchAutenticado(url: string, init: RequestInit = {}, retried = false): Promise<Response> {
    const response = await fetch(url, {
      ...init,
      headers: {
        ...(this.accessToken ? { 'Authorization': `Bearer ${this.accessToken}` } : {}),
        ...init.headers,
      },
      credentials: 'include',
    });

    if (response.status === 401 && !retried) {
      const refreshed = await this.tryRefresh();
      if (refreshed) return this.fetchAutenticado(url, init, true);
      this.onAuthExpired?.();
    }

    return response;
  }

  private async tryRefresh(): Promise<boolean> {
    try {
      const fullUrl = `${API_URL}/auth/refresh-token`;
      // O refresh token vem do cookie httpOnly (credentials: 'include').
      // Para compatibilidade legada, envia no body se ainda estiver em memória.
      const response = await fetch(fullUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.refreshTokenValue ? { refreshToken: this.refreshTokenValue } : {}),
        credentials: 'include'
      });
      if (response.status === 403) return this.sessaoRenovadaPorOutro();
      if (!response.ok) return false;
      const data = await response.json();
      if (!data.accessToken) return false;
      // Token mantido apenas em memória (não persistido em localStorage → imune a roubo via XSS).
      this.accessToken = data.accessToken;
      return true;
    } catch {
      return false;
    }
  }

  /**
   * O token de renovação vale uma vez. Se outra aba, ou o Lorwriter aberto no
   * Meu Estúdio, renovou no mesmo instante, esta renovação é recusada embora o
   * navegador já tenha o cookie novo. Confere a sessão pelo cookie antes de dar
   * o autor como deslogado.
   */
  private async sessaoRenovadaPorOutro(): Promise<boolean> {
    await new Promise(resolve => setTimeout(resolve, 400));
    const response = await fetch(`${API_URL}/auth/me`, { credentials: 'include' });
    if (!response.ok) return false;
    this.accessToken = null; // o cookie vale; o token em memória está vencido
    return true;
  }

  /**
   * Restaura a sessão no carregamento do app usando o cookie httpOnly de refresh,
   * sem depender de tokens no localStorage. Retorna o usuário atual ou null.
   */
  async bootstrapSession(): Promise<any | null> {
    const refreshed = await this.tryRefresh();
    if (!refreshed) return null;
    try {
      const data = await this.request<{ user: any }>('/auth/me');
      return data.user;
    } catch {
      return null;
    }
  }

  async logout(): Promise<void> {
    try {
      await this.request('/auth/logout', { method: 'POST' });
    } catch { /* ignora erros de rede no logout */ }
    this.accessToken = null;
    this.refreshTokenValue = null;
  }

  // ─── LGPD: direitos do titular ──────────────────────────────────────────────
  async getMe() {
    const data = await this.request<{ user: any }>('/auth/me');
    return data.user;
  }

  async updateMarketingConsent(marketing: boolean) {
    return this.request<{ success: boolean; marketing: boolean }>('/account/me/consent', {
      method: 'PUT',
      body: JSON.stringify({ marketing })
    });
  }

  async deleteMyAccount(password?: string) {
    return this.request<{ success: boolean; message: string }>('/account/me', {
      method: 'DELETE',
      body: JSON.stringify(password ? { password } : {})
    });
  }

  async uploadAvatar(file: File): Promise<{ avatar: string }> {
    // Multipart não passa pelo request(): o Content-Type do FormData (com
    // boundary) precisa ser definido pelo próprio browser.
    const form = new FormData();
    form.append('avatar', file);
    const response = await this.fetchAutenticado(`${API_URL}/account/me/avatar`, {
      method: 'POST',
      body: form,
    });
    if (!response.ok) {
      const errBody = await response.json().catch(() => ({}));
      throw new Error(errBody.error || `Erro ${response.status}`);
    }
    return response.json();
  }

  async exportMyData(): Promise<void> {
    const response = await this.fetchAutenticado(`${API_URL}/account/me/export`);
    if (!response.ok) throw new Error('Não foi possível exportar seus dados.');
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'meus-dados-lorflux.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  /**
   * `retryAuthOn401` (Fase 5 Bloco 2, Task 7): por padrão, um 401 é tratado
   * como "sessão expirada" — tenta renovar o accessToken e REPETE a mesma
   * chamada. Isso é errado para rotas onde 401 é resultado de NEGÓCIO (PIN
   * errado, senha errada) e não de sessão: o usuário está autenticado de
   * verdade, o refresh teria sucesso, e a chamada original seria reenviada
   * com o MESMO pin/senha errados — dobrando a contagem de tentativas no
   * servidor (services/parentalPinService.js persiste pinTentativas por
   * request). As rotas de PIN (updateParental/setParentalPin/recuperarPin)
   * chamam com `false` por isso — um 401 delas vira erro direto, sem
   * refresh nem replay.
   *
   * Fix round (MÉDIA 2): `retryAuthOn401=false` NÃO significa "nunca é
   * sessão" — essas 3 rotas passam por `verifyToken` (middlewares/
   * verifyToken.js) ANTES da lógica de negócio, então um accessToken
   * expirado enquanto o formulário do PIN estava aberto (>15min parado na
   * Conta) ainda produz 401, só que com uma das DUAS mensagens fixas do
   * middleware (`SESSION_401_MESSAGES` abaixo) — nunca as mensagens de
   * negócio das rotas ("PIN incorreto.", "PIN obrigatório.", "Senha
   * incorreta.", ...). Distinguir pela mensagem: se bater com o middleware,
   * tenta o refresh (mas NUNCA repete a chamada original — o corpo dela,
   * ex. um PIN, nunca chegou a ser avaliado pelo servidor, então repetir
   * não teria o que "confirmar de novo" com segurança) e relança um erro
   * com `sessaoRenovada: true` quando o refresh funciona, para o
   * componente mostrar um aviso neutro (fora do campo de PIN) e manter o
   * formulário aberto; se o refresh falhar, `onAuthExpired` roda normalmente
   * (mesmo desfecho do caminho com retry).
   */
  private async request<T>(path: string, options: RequestInit = {}, retried = false, retryAuthOn401 = true): Promise<T> {
    const fullUrl = `${API_URL}${path.startsWith('/') ? path : `/${path}`}`;

    let response: Response;
    try {
      response = await fetch(fullUrl, {
        ...options,
        headers: {
          'Content-Type': 'application/json',
          ...(this.accessToken ? { 'Authorization': `Bearer ${this.accessToken}` } : {}),
          'X-Anonymous-Id': getAnonymousId(),
          ...options.headers,
        },
        credentials: 'include'
      });

      if (this.isOffline) {
        this.isOffline = false;
        this.onStatusChange?.(false);
      }
    } catch (error: any) {
      // Erro de rede real — servidor inacessível
      this.isOffline = true;
      this.onStatusChange?.(true);
      console.warn(`[Lorflux] API offline — fallback ativado para: ${path}`);
      throw error;
    }

    if (!response.ok) {
      // `status` e o resto do corpo (ex.: tentativasRestantes do PIN) vão
      // junto no Error — quem chama (ParentalSettings) precisa deles além
      // da mensagem para decidir a UI (401 com contagem × 429 bloqueado).
      const construirErro = (body: any, status: number) => {
        const error: any = new Error(body.error || `Erro ${status}`);
        error.status = status;
        if (body.tentativasRestantes !== undefined) error.tentativasRestantes = body.tentativasRestantes;
        // Fase 5 Bloco 3: código de negócio (ex.: 'propria_obra') — a UI
        // escolhe a mensagem i18n por ele, não pelo texto PT do servidor.
        if (body.code) error.code = body.code;
        // Fase 6: no 403 de conteúdo pago, o servidor manda título e capa da
        // OBRA (utils/autorizacaoConteudo.js, responderBloqueio) justamente
        // para a tela de convite ter cara de oferta. Sem copiar aqui, o leitor
        // caía no fallback e mostrava o título do EPISÓDIO sem capa nenhuma —
        // achado no E2E da T7, invisível para os testes de componente, que
        // entregam `obra` já pronto.
        if (body.obra) error.obra = body.obra;
        // Frente A: o envio de pasta recusado volta com a lista de problemas
        // por arquivo (a tela mostra cada um no arquivo certo).
        if (Array.isArray(body.problemas)) error.problemas = body.problemas;
        return error;
      };

      if (response.status === 401 && !retried) {
        if (retryAuthOn401) {
          const refreshed = await this.tryRefresh();
          if (refreshed) return this.request<T>(path, options, true, retryAuthOn401);
          this.onAuthExpired?.();
        } else {
          // Response.json() só pode ser lido uma vez — decide aqui (sessão
          // × negócio) e reaproveita o mesmo `body` nos dois desfechos,
          // nunca chama `response.json()` de novo.
          const body = await response.json().catch(() => ({}));
          if (SESSION_401_MESSAGES.includes(body.error)) {
            const refreshed = await this.tryRefresh();
            const error = construirErro(body, 401);
            if (refreshed) error.sessaoRenovada = true;
            else this.onAuthExpired?.();
            throw error;
          }
          throw construirErro(body, response.status);
        }
      }

      const errBody = await response.json().catch(() => ({}));
      throw construirErro(errBody, response.status);
    }

    return await response.json();
  }

  setToken(token: string) {
    this.accessToken = token;
  }

  setRefreshToken(token: string) {
    this.refreshTokenValue = token;
  }

  /**
   * Preços REAIS da assinatura (routes/payment.js GET /payment/precos). O
   * valor fixo de utils/localizedPrice.ts vira só reserva para quando o
   * Stripe não responder.
   */
  async getPrecosPremium() {
    return this.request<{ precos: Record<string, { centavos: number; moeda: string }> }>('/payment/precos');
  }
  async createCheckoutSession() {
    const locale = typeof navigator !== 'undefined' ? navigator.language : 'pt-BR';
    return this.request<{ url: string }>('/payment/create-checkout', {
      method: 'POST',
      body: JSON.stringify({ locale })
    });
  }

  /**
   * Valida no servidor um comprovante da Google Play (Fase 6, T5). O
   * `productId` NÃO é mandado de propósito: o servidor usa o que a própria
   * Play responder, senão o cliente poderia pedir a confirmação de outro
   * produto (routes/mobilePayment.js).
   */
  async verificarCompraPlay(purchaseToken: string) {
    return this.request<{ success: boolean; premiumExpiresAt: string | null }>('/mobile/verify-google', {
      method: 'POST',
      body: JSON.stringify({ purchaseToken })
    });
  }

  async login(credentials: any) {
    const data = await this.request<{ user: any; accessToken: string; refreshToken?: string }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(credentials)
    });
    this.accessToken = data.accessToken;
    if (data.refreshToken) this.refreshTokenValue = data.refreshToken;
    return { ...data.user, accessToken: data.accessToken, refreshToken: data.refreshToken };
  }

  async googleLogin(credential: string) {
    const data = await this.request<{ user: any; accessToken: string; refreshToken?: string }>('/auth/google', {
      method: 'POST',
      body: JSON.stringify({ credential })
    });
    this.accessToken = data.accessToken;
    if (data.refreshToken) this.refreshTokenValue = data.refreshToken;
    return { ...data.user, accessToken: data.accessToken, refreshToken: data.refreshToken };
  }

  async register(credentials: { email: string; password: string; nome: string; acceptedTerms: boolean }) {
    const data = await this.request<{ user: any; accessToken: string; refreshToken?: string }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(credentials)
    });
    this.accessToken = data.accessToken;
    if (data.refreshToken) this.refreshTokenValue = data.refreshToken;
    return { ...data.user, accessToken: data.accessToken, refreshToken: data.refreshToken };
  }

  async forgotPassword(email: string) {
    return this.request<{ message: string }>('/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email })
    });
  }

  async resetPassword(token: string, password: string) {
    return this.request<{ message: string }>('/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ token, password })
    });
  }

  async getSeries(type?: string) {
    const path = type ? `/content/series?type=${type}` : '/content/series';
    return this.request<any[]>(path);
  }

  // GET /api/content/recommendations?type= — Fase 4 Bloco 4 (algoritmo).
  // Mesmo shape de getSeries (lista de séries publicadas do tipo), já na
  // ordem 50/30/20 do routes/content.js. A identidade anônima que alimenta a
  // Afinidade do leitor é a MESMA do progresso: request() já injeta
  // X-Anonymous-Id em toda chamada (linha ~152 acima) — nada extra aqui.
  async getRecommendations(type: 'hqcine' | 'vcine' | 'hiqua') {
    return this.request<any[]>(`/content/recommendations?type=${type}`);
  }

  // Busca uma série específica direto na API — ao contrário de procurar num
  // array já carregado pela tela, não depende de nenhum estado local ter
  // chegado antes (usado pelo carrossel "Continuar", que pode aparecer antes
  // da listagem normal da aba terminar de carregar).
  async getSeriesById(id: string | number) {
    return this.request<any>(`/content/series/${id}`);
  }

  // Retorna { seasons: [], episodes } para compatibilidade com VFilm e HiQua
  async getSeriesContent(id: string | number) {
    try {
      const episodes = await this.request<any[]>(`/content/series/${id}/episodes`);
      return { seasons: [], episodes };
    } catch (e) {
      return { seasons: [], episodes: [] };
    }
  }

  async getEpisodesBySeries(seriesId: string | number) {
    try {
      return await this.request<any[]>(`/content/series/${seriesId}/episodes`);
    } catch (e) {
      return [];
    }
  }

  async getEpisode(id: string | number) {
    return this.request<any>(`/content/episodes/${id}`);
  }

  async addPanels(episodeId: string, panels: { image_url: string; order: number }[]) {
    return this.request<any>(`/content/episodes/${episodeId}/panels`, {
      method: 'POST',
      body: JSON.stringify({ panels })
    });
  }

  async deletePanel(episodeId: string, index: number) {
    return this.request<any>(`/content/episodes/${episodeId}/panels/${index}`, { method: 'DELETE' });
  }

  // `panelId` (o `_id` do painel que a tela viu): o servidor acha o painel por
  // ele, e um painel apagado no meio de um lote não desloca o balão para o vizinho.
  async updatePanelTranslation(episodeId: string, panelIndex: number, language: string, imageUrl: string, panelId?: string) {
    return this.request<any>(`/content/episodes/${episodeId}/panels/${panelIndex}/translations`, {
      method: 'PUT',
      body: JSON.stringify({ language, imageUrl, ...(panelId ? { panelId } : {}) })
    });
  }

  async deletePanelTranslation(episodeId: string, panelIndex: number, language: string) {
    return this.request<any>(`/content/episodes/${episodeId}/panels/${panelIndex}/translations/${language}`, {
      method: 'DELETE'
    });
  }

  async getMyChannels() {
    try {
      return await this.request<any[]>('/channels/me');
    } catch (e) {
      return [];
    }
  }

  async createChannel(data: any) {
    return this.request<any>('/channels', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  // Fase 5 Bloco 2, Task 8 (higiene do Bloco 1): `includeInactive` — só tem
  // efeito para admin (a rota já é admin-only) — devolve TODOS os canais,
  // com `isActive` no shape; sem o parâmetro, só ativos (regressão do shape
  // antigo, usado pelo formulário de séries).
  async listChannels(includeInactive = false) {
    return this.request<any[]>(`/channels${includeInactive ? '?includeInactive=true' : ''}`);
  }

  // ─── Royalties (Fase 3, admin) ─────────────────────────────────────────────
  async getRoyaltyReport(period: string) {
    return this.request<any>(`/admin/royalties/report?period=${encodeURIComponent(period)}`);
  }

  // Fase 7 B3: receita do AdSense do mês (centavos), informada pelo admin.
  async setAdsenseRevenue(period: string, valorCents: number, observacao = '') {
    return this.request<any>('/admin/royalties/adsense', {
      method: 'PUT',
      body: JSON.stringify({ period, valorCents, observacao })
    });
  }

  async getAdsReport(period: string) {
    return this.request<any>(`/admin/ads/relatorio?period=${encodeURIComponent(period)}`);
  }

  async closeRoyaltyPeriod(period: string, poolFinal: number) {
    return this.request<any>('/admin/royalties/close', {
      method: 'POST',
      body: JSON.stringify({ period, poolFinal })
    });
  }

  async getRoyaltyPeriods() {
    return this.request<any[]>('/admin/royalties/periods');
  }

  async verifyRoyaltyIntegrity() {
    return this.request<{ ok: boolean; checked: number; brokenAt?: number }>('/admin/royalties/verify-integrity');
  }

  async downloadRoyaltyCsv(period: string): Promise<void> {
    const response = await this.fetchAutenticado(`${API_URL}/admin/royalties/export.csv?period=${encodeURIComponent(period)}`);
    if (!response.ok) throw new Error('Não foi possível exportar o CSV.');
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `royalties-${period}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  /**
   * Um anúncio próprio para o lugar: o banner do feed só recebe anúncio com
   * imagem (nunca toca vídeo); a tela cheia recebe imagem ou vídeo (fase 8).
   */
  async getRandomAd(lugar: LugarDoAnuncio) {
    try {
      const ads = await this.request<any[]>('/content/ads');
      // Terceiros primeiro, promoção da Lorflux depois (Fase 7 B3).
      return escolherAnuncio((Array.isArray(ads) ? ads : []).filter(a => cabeNoLugar(a, lugar)));
    } catch (e) {
      // empty state
    }
    return null;
  }

  // Métricas de anúncio — fire-and-forget: falha de rede nunca afeta a exibição.
  trackAdImpression(adId: string) {
    if (!adId) return;
    this.request(`/admin/ads/${adId}/impression`, { method: 'POST' }).catch(() => {});
  }

  trackAdClick(adId: string) {
    if (!adId) return;
    this.request(`/admin/ads/${adId}/click`, { method: 'POST' }).catch(() => {});
  }

  // Admin
  async getAdminStats() {
    return this.request<any>('/admin/management/stats');
  }

  async getAdminContent(page = 1) {
    return this.request<any>(`/admin/management/content?page=${page}`);
  }

  async reorderContent(items: { id: string; order_index: number }[]) {
    return this.request<any>('/admin/management/reorder', {
      method: 'PUT',
      body: JSON.stringify({ items })
    });
  }

  async createSeries(data: any) {
    return this.request<any>('/content/series', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  async createEpisode(data: any) {
    return this.request<any>('/content/episodes', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  async updateSeries(id: string, data: Partial<{ title: string; genre: string; description: string; isPremium: boolean; channelId: string; isPublished: boolean; releaseDay: number | null; tags: string[]; content_rating: 'kids' | 'teen' | 'young' | null; isFechada: boolean; bilhetePrecoCents: number | null; isOriginal: boolean; licencaAte: string | null }>) {
    return this.request<any>(`/content/series/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data)
    });
  }

  async updateEpisode(id: string, data: Partial<{ thumbnail: string; title: string; description: string; isPremium: boolean; video_url: string; status: string }>) {
    return this.request<any>(`/content/episodes/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data)
    });
  }

  async deleteSeries(id: string) {
    return this.request<any>(`/content/series/${id}`, { method: 'DELETE' });
  }

  async deleteEpisode(id: string) {
    return this.request<any>(`/content/episodes/${id}`, { method: 'DELETE' });
  }

  async clearSeriesThumbnail(seriesId: string): Promise<void> {
    await this.request(`/content/series/${seriesId}`, {
      method: 'PUT',
      body: JSON.stringify({ cover_image: '' })
    });
  }

  async uploadSeriesThumbnail(seriesId: string, file: File, seriesSlug?: string): Promise<string> {
    // Upload para Bunny Storage e atualiza cover_image da série
    const url = await this.uploadImageToBunny(file, seriesSlug);
    await this.request(`/content/series/${seriesId}`, {
      method: 'PUT',
      body: JSON.stringify({ cover_image: url })
    });
    return url;
  }

  async checkBunnyVideoStatus(videoId: string): Promise<{ bunnyStatus: number; mongoStatus: string }> {
    return this.request(`/bunny/video-status/${encodeURIComponent(videoId)}`);
  }

  async getSignedVideoUrl(videoId: string): Promise<string> {
    const data = await this.request<{ signedUrl: string }>(`/bunny/signed-url?videoId=${encodeURIComponent(videoId)}`);
    return data.signedUrl;
  }

  async initBunnyUpload(title: string, episodeId: string) {
    return this.request<any>('/bunny/upload', {
      method: 'POST',
      body: JSON.stringify({ title, episodeId })
    });
  }

  // Votes
  async getMyVote(episodeId: string | number) {
    try {
      return await this.request<{ type: 'like' | 'dislike' } | null>(`/content/episodes/${episodeId}/vote`);
    } catch (e) {
      return null;
    }
  }

  async vote(episodeId: string | number, type: 'like' | 'dislike') {
    return this.request<any>(`/content/episodes/${episodeId}/vote`, {
      method: 'POST',
      body: JSON.stringify({ type })
    });
  }

  async removeVote(episodeId: string | number) {
    return this.request<any>(`/content/episodes/${episodeId}/vote`, { method: 'DELETE' });
  }

  // Votos por série (curtida na obra)
  async getSeriesVote(seriesId: string | number) {
    try {
      return await this.request<{ myVote: 'like' | 'dislike' | null; likes: number }>(`/content/series/${seriesId}/vote`);
    } catch (e) {
      return { myVote: null, likes: 0 };
    }
  }

  async voteSeries(seriesId: string | number, type: 'like' | 'dislike' = 'like') {
    return this.request<any>(`/content/series/${seriesId}/vote`, {
      method: 'POST',
      body: JSON.stringify({ type })
    });
  }

  async removeSeriesVote(seriesId: string | number) {
    return this.request<any>(`/content/series/${seriesId}/vote`, { method: 'DELETE' });
  }

  // Favoritos (Minha Lista)
  async getFavorites() {
    try {
      return await this.request<{ seriesId: string; series: any }[]>('/favorites');
    } catch (e) {
      return [];
    }
  }

  async addFavorite(seriesId: string | number) {
    const result = await this.request<{ favorited: boolean }>(`/favorites/${seriesId}`, { method: 'POST' });
    // Ponto único de integração do prompt contextual de push (Fase 4 Bloco 2,
    // Task 8): PushPrompt escuta este evento — nenhuma das três abas (HQCine/
    // VCine/Hi-Qua) precisa saber de push.
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('lorflux:favorited'));
    }
    return result;
  }

  async removeFavorite(seriesId: string | number) {
    return this.request<{ favorited: boolean }>(`/favorites/${seriesId}`, { method: 'DELETE' });
  }

  async getEpisodeMetrics(episodeId: string | number) {
    return this.request<{ likes: number; dislikes: number; total: number }>(`/admin/episodes/${episodeId}/metrics`);
  }

  // Settings (público)
  async getPublicSettings(): Promise<Record<string, string>> {
    try {
      return await this.request<Record<string, string>>('/settings/public');
    } catch {
      return {};
    }
  }

  // Settings (admin)
  async getAdminSettings(): Promise<any[]> {
    return this.request<any[]>('/settings');
  }

  async updateSetting(key: string, value: string, label?: string): Promise<any> {
    return this.request<any>(`/settings/${key}`, {
      method: 'PUT',
      body: JSON.stringify({ value, label })
    });
  }

  // Ads (admin)
  async getAds() {
    return this.request<any[]>('/admin/ads');
  }

  // Fase 8: o anúncio tem imagem OU vídeo enviado (`video_id`, de
  // autorizarEnvioVideoAnuncio). `video_id: null` tira o vídeo do anúncio.
  async createAd(data: { title: string; image_url?: string; video_id?: string | null; video_url?: string; tipo?: 'terceiro' | 'promocao'; formato?: LugarDoAnuncio; link_url?: string; obra_id?: string | null; capitulo_id?: string | null; advertiser?: string; startsAt?: string; endsAt?: string }) {
    return this.request<any>('/admin/ads', { method: 'POST', body: JSON.stringify(data) });
  }

  async updateAd(id: string, data: Partial<{ title: string; image_url: string; video_id: string | null; video_url: string; tipo: 'terceiro' | 'promocao'; formato: LugarDoAnuncio; link_url: string; obra_id: string | null; capitulo_id: string | null; advertiser: string; isActive: boolean; startsAt: string; endsAt: string }>) {
    return this.request<any>(`/admin/ads/${id}`, { method: 'PUT', body: JSON.stringify(data) });
  }

  // ─── Projeto 805968: seletor de obra ou capítulo do anúncio (botão "+") ──
  // routes/ads.js. 20 por página; `temMais` diz se há próxima página.
  async buscarObrasDoAnuncio(q: string, pagina = 1) {
    const qs = new URLSearchParams({ q, pagina: String(pagina) });
    return this.request<{ itens: { _id: string; title: string; cover_image: string | null; content_type: string; isPublished: boolean }[]; pagina: number; temMais: boolean }>(`/admin/ads/obras?${qs}`);
  }

  async capitulosDaObraDoAnuncio(obraId: string, q: string, pagina = 1) {
    const qs = new URLSearchParams({ q, pagina: String(pagina) });
    return this.request<{ itens: { _id: string; title: string; episode_number: number; publicado: boolean }[]; pagina: number; total: number; temMais: boolean }>(`/admin/ads/obras/${encodeURIComponent(obraId)}/capitulos?${qs}`);
  }

  // ─── Projeto 806283: coleções de obras e capítulos ────────────────────────
  // routes/colecoes.js (dono e público) e routes/colecoesAdmin.js (moderação).
  // Capa vai em multipart (campo `capa`): o Content-Type com boundary é do browser.
  async getColecao(id: string) {
    return this.request<ColecaoCompleta>(`/colecoes/${encodeURIComponent(id)}`);
  }

  async minhasColecoes() {
    return this.request<ColecaoResumo[]>('/colecoes/minhas');
  }

  private async enviarColecao(path: string, method: 'POST' | 'PUT', dados: { title?: string; description?: string; capa?: File | null }): Promise<ColecaoResumo> {
    const form = new FormData();
    if (dados.title !== undefined) form.append('title', dados.title);
    if (dados.description !== undefined) form.append('description', dados.description);
    if (dados.capa) form.append('capa', dados.capa);
    const response = await this.fetchAutenticado(`${API_URL}${path}`, { method, body: form });
    if (!response.ok) {
      const errBody = await response.json().catch(() => ({}));
      const erro: any = new Error(errBody.error || `Erro ${response.status}`);
      erro.status = response.status;
      if (errBody.code) erro.code = errBody.code;
      throw erro;
    }
    return response.json();
  }

  async criarColecao(dados: { title: string; description?: string; capa?: File | null }) {
    return this.enviarColecao('/colecoes', 'POST', dados);
  }

  async atualizarColecao(id: string, dados: { title?: string; description?: string; capa?: File | null }) {
    return this.enviarColecao(`/colecoes/${encodeURIComponent(id)}`, 'PUT', dados);
  }

  async tirarCapaDaColecao(id: string) {
    return this.request<ColecaoResumo>(`/colecoes/${encodeURIComponent(id)}/capa`, { method: 'DELETE' });
  }

  async excluirColecao(id: string) {
    return this.request<{ success: boolean }>(`/colecoes/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  async adicionarItemNaColecao(id: string, item: { tipo: 'obra' | 'capitulo'; seriesId: string; episodeId?: string }) {
    return this.request<ColecaoResumo>(`/colecoes/${encodeURIComponent(id)}/itens`, { method: 'POST', body: JSON.stringify(item) });
  }

  async reordenarColecao(id: string, ordem: string[]) {
    return this.request<ColecaoResumo>(`/colecoes/${encodeURIComponent(id)}/itens/ordem`, { method: 'PUT', body: JSON.stringify({ ordem }) });
  }

  async tirarItemDaColecao(id: string, itemId: string) {
    return this.request<ColecaoResumo>(`/colecoes/${encodeURIComponent(id)}/itens/${encodeURIComponent(itemId)}`, { method: 'DELETE' });
  }

  async adminColecoes(q: string, pagina = 1) {
    const qs = new URLSearchParams({ q, pagina: String(pagina) });
    return this.request<{ itens: (ColecaoResumo & { criador: string; createdAt: string })[]; pagina: number; temMais: boolean; aviso?: string }>(`/admin/colecoes?${qs}`);
  }

  async adminTirarCapaDaColecao(id: string) {
    return this.request<ColecaoResumo>(`/admin/colecoes/${encodeURIComponent(id)}/capa`, { method: 'DELETE' });
  }

  async adminExcluirColecao(id: string) {
    return this.request<{ success: boolean }>(`/admin/colecoes/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  // ─── Fase 8, item 2: vídeo do anúncio enviado no cadastro ─────────────────
  // routes/ads.js. O arquivo vai do navegador direto ao Bunny Stream
  // (utils/envioVideoTus.ts, o mesmo do vídeo do episódio); aqui só a
  // autorização, o estado da conversão e o descarte do vídeo não salvo.
  async autorizarEnvioVideoAnuncio(dados: { tamanho: number; tipo: string; nome: string; duracao?: number | null; largura?: number | null; altura?: number | null }) {
    return this.request<AutorizacaoEnvioVideo>('/admin/ads/videos/autorizacao', { method: 'POST', body: JSON.stringify(dados) });
  }

  async getEstadoVideoAnuncio(videoId: string) {
    return this.request<EstadoVideoAnuncio>(`/admin/ads/videos/${encodeURIComponent(videoId)}`);
  }

  async descartarVideoAnuncio(videoId: string) {
    return this.request<{ descartado: boolean }>(`/admin/ads/videos/${encodeURIComponent(videoId)}`, { method: 'DELETE' });
  }

  async deleteAd(id: string) {
    return this.request<any>(`/admin/ads/${id}`, { method: 'DELETE' });
  }

  // Users (admin)
  async getAdminUsers(page = 1, filters: { role?: string; isPremium?: boolean } = {}) {
    const params = new URLSearchParams({ page: String(page) });
    if (filters.role) params.set('role', filters.role);
    if (filters.isPremium !== undefined) params.set('isPremium', String(filters.isPremium));
    return this.request<{ users: any[]; total: number; pages: number; page: number }>(`/admin/users?${params}`);
  }

  async toggleUserPremium(id: string) {
    return this.request<{ id: string; isPremium: boolean }>(`/admin/users/${id}/toggle-premium`, { method: 'PUT' });
  }

  async toggleUserActive(id: string, isActive: boolean) {
    return this.request<any>(`/admin/users/toggle-status/${id}`, { method: 'PUT', body: JSON.stringify({ isActive }) });
  }

  async uploadImageToBunny(file: File, seriesSlug?: string): Promise<string> {
    const formData = new FormData();
    formData.append('image', file);
    if (seriesSlug) formData.append('seriesSlug', seriesSlug);
    const fullUrl = `${API_URL}/bunny/upload-image`;
    const response = await this.fetchAutenticado(fullUrl, {
      method: 'POST',
      body: formData,
    });
    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      throw new Error(err.error || `Erro ao fazer upload: ${response.status}`);
    }
    const data = await response.json();
    return data.url;
  }

  async uploadImagesBatchToBunny(files: File[], seriesSlug?: string): Promise<{ results: Array<{ success: boolean; filename: string; index: number; url?: string; error?: string }>; successCount: number; failCount: number; total: number }> {
    const formData = new FormData();
    files.forEach(f => formData.append('images', f));
    if (seriesSlug) formData.append('seriesSlug', seriesSlug);
    const fullUrl = `${API_URL}/bunny/upload-image-batch`;
    const response = await this.fetchAutenticado(fullUrl, {
      method: 'POST',
      body: formData,
    });
    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      throw new Error(err.error || `Erro ao fazer upload em lote: ${response.status}`);
    }
    return response.json();
  }

  async uploadAudioToBunny(file: File): Promise<{ url: string }> {
    const formData = new FormData();
    formData.append('audio', file);
    const fullUrl = `${API_URL}/bunny/upload-audio`;
    const response = await this.fetchAutenticado(fullUrl, {
      method: 'POST',
      body: formData,
    });
    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      throw new Error(err.error || `Erro ao fazer upload de áudio: ${response.status}`);
    }
    return response.json();
  }

  async updateEpisodeAudio(episodeId: string, payload: { audioTrack1Url?: string; audioTrack1Lang?: string; audioTrack2Url?: string; audioTrack2Lang?: string; audioTrack3Url?: string; audioTrack3Lang?: string; audioTrack4Url?: string; audioTrack4Lang?: string; hlsAudioLabels?: string[] }) {
    return this.request<any>(`/admin/management/episodes/${episodeId}/audio`, {
      method: 'PATCH',
      body: JSON.stringify(payload)
    });
  }

  async updateEpisodeWebtoonLabels(episodeId: string, webtoonLanguageLabels: { pt?: string; en?: string; es?: string; zh?: string }) {
    return this.request<any>(`/admin/management/episodes/${episodeId}/webtoon-labels`, {
      method: 'PATCH',
      body: JSON.stringify({ webtoonLanguageLabels })
    });
  }

  // ─── Bilhete de Cinema (Fase 7, frente C) ───────────────────────────────────

  async criarSessaoBilhete(seriesId: string): Promise<{ url: string }> {
    // Dentro do app da Play nao se vende o bilhete (regra da loja): nenhuma
    // requisicao de checkout sai, mesmo que a UI seja chamada por engano.
    if (estaNoAppAndroid()) throw new Error('Bilhete indisponivel neste app.');
    return this.request<{ url: string }>('/bilhete/create-session', { method: 'POST', body: JSON.stringify({ seriesId }) });
  }

  async getMeusBilhetes() {
    return this.request<{ bilhetes: any[] }>('/bilhete/me');
  }

  // ─── Legendas e capas por idioma (Fase 7, frente B) ─────────────────────────

  private caminhoMidiaIdioma(tipo: TipoMidiaIdioma, id: string, idioma: string) {
    const base = `${API_URL}/midia-idioma`;
    if (tipo === 'legenda') return `${base}/episodios/${id}/legendas/${idioma}`;
    if (tipo === 'capaEpisodio') return `${base}/episodios/${id}/capa/${idioma}`;
    return `${base}/obras/${id}/capa/${idioma}`;
  }

  /** Texto WebVTT da legenda, lido com o login (a mesma porta do vídeo). */
  async getLegendaTexto(episodeId: string, idioma: string): Promise<string> {
    const response = await this.fetchAutenticado(this.caminhoMidiaIdioma('legenda', episodeId, idioma));
    if (!response.ok) throw new Error(`Legenda indisponível (${response.status})`);
    return response.text();
  }

  async enviarMidiaIdioma(tipo: TipoMidiaIdioma, id: string, idioma: string, file: File): Promise<any> {
    const form = new FormData();
    form.append('arquivo', file);
    const response = await this.fetchAutenticado(this.caminhoMidiaIdioma(tipo, id, idioma), { method: 'PUT', body: form });
    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      throw new Error(err.error || `Erro ${response.status}`);
    }
    return response.json();
  }

  async removerMidiaIdioma(tipo: TipoMidiaIdioma, id: string, idioma: string): Promise<any> {
    const response = await this.fetchAutenticado(this.caminhoMidiaIdioma(tipo, id, idioma), { method: 'DELETE' });
    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      throw new Error(err.error || `Erro ${response.status}`);
    }
    return response.json();
  }

  async searchContent(q: string) {
    const trimmed = q.trim();
    if (trimmed.length < 2) return { series: [], episodes: [] };
    try {
      return await this.request<{ series: any[]; episodes: any[] }>(`/content/search?q=${encodeURIComponent(trimmed)}`);
    } catch {
      return { series: [], episodes: [] };
    }
  }

  // Agenda de lançamentos — público, sem auth. Chaves "0".."6" sempre
  // presentes (0=domingo..6=sábado, igual a Date.getDay()); erro de rede
  // propaga (this.request lança) para o AgendaView mostrar seu próprio aviso.
  async getAgenda(): Promise<Record<string, AgendaItem[]>> {
    return this.request<Record<string, AgendaItem[]>>('/content/agenda');
  }

  async uploadVideoToBunny(file: File, episodeId: string, title: string): Promise<{ bunnyVideoId: string; videoUrl?: string }> {
    const formData = new FormData();
    formData.append('video', file);
    formData.append('episodeId', episodeId);
    formData.append('title', title);
    const fullUrl = `${API_URL}/bunny/upload-video`;
    const response = await this.fetchAutenticado(fullUrl, {
      method: 'POST',
      body: formData,
    });
    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      throw new Error(err.error || `Erro ao fazer upload do vídeo: ${response.status}`);
    }
    return response.json();
  }

  // ─── Fase 4: progresso de leitura ───────────────────────────────────────────
  async saveProgress(dados: {
    seriesId: string; episodeId: string;
    contentType: 'hqcine' | 'vcine' | 'hiqua';
    percent: number; position?: number;
  }) {
    return this.request('/me/progress', { method: 'PUT', body: JSON.stringify(dados) });
  }

  async getContinueList(contentType?: 'hqcine' | 'vcine' | 'hiqua') {
    const path = contentType ? `/me/continue?contentType=${contentType}` : '/me/continue';
    return this.request<any[]>(path);
  }

  // Progresso de UM episódio específico, sem as regras de poda/dedupe/teto do
  // carrossel — usado pela restauração de "onde parei" no leitor/player.
  // Devolve a linha crua ou null (não lança quando não há progresso).
  async getProgressForEpisode(episodeId: string) {
    return this.request<any | null>(`/me/progress/${episodeId}`);
  }

  /** Chamado logo após login/cadastro para levar o histórico do visitante à conta. */
  async claimProgress(anonymousId: string) {
    return this.request<{ movidos: number; fundidos: number }>('/me/progress/claim', {
      method: 'POST',
      body: JSON.stringify({ anonymousId }),
    });
  }

  // ─── Fase 4 Bloco 2: push (notificação de capítulo novo) ───────────────────
  /** Sem auth — chave pública VAPID usada por pushManager para assinar o push deste aparelho. */
  async getPushPublicKey() {
    return this.request<{ publicKey: string | null }>('/push/public-key');
  }

  // Shape real de routes/push.js: 200/201 com { subscribed: true } (upsert por endpoint).
  async subscribePush(sub: PushSubscriptionPayload) {
    return this.request<{ subscribed: true }>('/me/push/subscribe', {
      method: 'POST',
      body: JSON.stringify(sub),
    });
  }

  // Shape real de routes/push.js: { removed: <deletedCount> } (0 ou 1).
  async unsubscribePush(endpoint: string) {
    return this.request<{ removed: number }>('/me/push/subscribe', {
      method: 'DELETE',
      body: JSON.stringify({ endpoint }),
    });
  }

  /** endpoint vazio ainda é uma consulta válida (aparelho sem subscription local). */
  async getPushStatus(endpoint: string) {
    return this.request<{ thisDevice: boolean; anyDevice: boolean }>(`/me/push/status?endpoint=${encodeURIComponent(endpoint)}`);
  }

  // ─── Fase 4 Bloco 3: Super Reader (apoio direto ao autor) ──────────────────
  /**
   * Exige login (verifyToken em routes/superReader.js). `amountCents` SEMPRE
   * em centavos inteiros (ruling P1 do bloco — o DonateButton morto errou
   * exatamente isso, mandando reais). Devolve a URL da sessão de checkout do
   * Stripe; quem chama redireciona (`window.location.href = url`).
   */
  async createSuperReaderSession(seriesId: string, amountCents: number, currency: string) {
    return this.request<{ url: string }>('/superreader/create-session', {
      method: 'POST',
      body: JSON.stringify({ seriesId, amountCents, currency }),
    });
  }

  // Shape real de routes/superReader.js GET /me: selo derivado (>=1 contribuição
  // própria) + lista das contribuições, mais recente primeiro. Nunca traz
  // stripeSessionId nem os campos de share — só o que a Conta precisa mostrar.
  async getSuperReaderMe() {
    return this.request<{
      superReader: boolean;
      contribuicoes: { seriesTitle: string | null; amountCents: number; currency: string; createdAt: string }[];
    }>('/superreader/me');
  }

  /** Sem auth — o frontend monta os valores rápidos (mínimo, 2x, 4x) a partir daqui. */
  async getSuperReaderMin() {
    return this.request<{ minCents: number }>('/superreader/min');
  }

  // ─── Fase 5 Bloco 1: Portal do Ilustrador (Meu Estúdio) ────────────────────
  // Shapes reais de routes/portal.js — ver comentários lá para o contrato
  // completo de cada rota. 403 (não é dono de canal ativo) chega como Error
  // comum (this.request lança); quem chama decide o que fazer (o cartão da
  // Conta trata qualquer falha como "não mostrar").

  async getMeuEstudio() {
    return this.request<{
      canais: { channelId: string; name: string; avatar: string | null; obras: number; pendentes: number; mensagensNaoLidas: number }[];
    }>('/portal/meu-estudio');
  }

  // period 'YYYY-MM' opcional — sem ele, o backend usa o mês corrente.
  // Mês corrente: canais vêm SEM `amount` (nunca R$ antes do fechamento).
  async getPortalResumo(period?: string) {
    const path = period ? `/portal/resumo?period=${encodeURIComponent(period)}` : '/portal/resumo';
    return this.request<{
      period: string;
      status: 'aberto' | 'fechado';
      canais: { channelId: string; channelName: string; points: number; share: number; amount?: number }[];
      superReader: { porCanal: { channelId: string; channelName: string | null; apoios: number; autorCents: number }[] };
      periodosFechadosDisponiveis: string[];
    }>(path);
  }

  // Lista as próprias séries (rascunho/em análise/publicada), mais recente
  // primeiro — GET /api/portal/series (routes/portal.js).
  async getPortalSeries() {
    return this.request<{ series: any[] }>('/portal/series');
  }

  // `tags` (Fase 5 Bloco 2, Task 6): até 8 slugs do vocabulário fechado —
  // PORTAL_SERIES_FIELDS passou a aceitar (INVERSÃO deliberada do contrato
  // do Bloco 1, ver routes/portal.js).
  async createPortalSeries(data: { title: string; description?: string; content_rating_sugerida?: 'kids' | 'teen' | 'young' | null; channelId?: string; tags?: string[]; content_type?: 'hiqua' | 'vcine' | 'hqcine' }) {
    return this.request<any>('/portal/series', { method: 'POST', body: JSON.stringify(data) });
  }

  async updatePortalSeries(id: string, data: Partial<{ title: string; description: string; cover_image: string; content_rating_sugerida: 'kids' | 'teen' | 'young' | null; tags: string[] }>) {
    return this.request<any>(`/portal/series/${id}`, { method: 'PUT', body: JSON.stringify(data) });
  }

  async createPortalEpisodio(seriesId: string, data: { title: string; description?: string; episode_number: number; thumbnail?: string }) {
    return this.request<any>(`/portal/series/${seriesId}/episodios`, { method: 'POST', body: JSON.stringify(data) });
  }

  async addPortalPaineis(episodeId: string, panels: { image_url: string; order: number }[]) {
    return this.request<{ success: boolean; panelCount: number; episode: any }>(`/portal/episodios/${episodeId}/paineis`, {
      method: 'POST',
      body: JSON.stringify({ panels }),
    });
  }

  /**
   * Camada de idioma de UM painel do capítulo em rascunho (Meu Estúdio).
   * Mesmo contrato da rota do Master (PUT .../panels/:idx/translations).
   */
  async addPortalPainelTraducao(episodeId: string, indice: number, language: string, imageUrl: string, panelId?: string) {
    return this.request<{ success: boolean; panel: any }>(`/portal/episodios/${episodeId}/paineis/${indice}/traducoes`, {
      method: 'PUT',
      body: JSON.stringify({ language, imageUrl, ...(panelId ? { panelId } : {}) }),
    });
  }
  async enviarPortalSerie(seriesId: string) {
    return this.request<any>(`/portal/series/${seriesId}/enviar`, { method: 'POST' });
  }

  async enviarPortalEpisodio(episodeId: string) {
    return this.request<any>(`/portal/episodios/${episodeId}/enviar`, { method: 'POST' });
  }

  // limit default do backend é 100 (thread pequena — não pagina neste bloco,
  // ver spec/plano); `before` (ISO) só quando o caller explicitamente rolar
  // pra cima.
  async getPortalMensagens(params: { canalId?: string; limit?: number; before?: string } = {}) {
    const qs = new URLSearchParams();
    if (params.canalId) qs.set('canalId', params.canalId);
    if (params.limit !== undefined) qs.set('limit', String(params.limit));
    if (params.before) qs.set('before', params.before);
    const query = qs.toString();
    return this.request<{ canalId: string; mensagens: any[] }>(`/portal/mensagens${query ? `?${query}` : ''}`);
  }

  async sendPortalMensagem(data: { texto: string; canalId?: string }) {
    return this.request<any>('/portal/mensagens', { method: 'POST', body: JSON.stringify(data) });
  }

  // Upload do ilustrador (Fase 5 Bloco 1, Task 5): contrato PRÓPRIO, diferente
  // do admin — envia `seriesId` real (não `seriesSlug` texto-livre); o
  // servidor resolve série→canal→dono e deriva o slug lá dentro. Mesmas rotas
  // de uploadImageToBunny/uploadImagesBatchToBunny (upload-image[-batch]),
  // que já aceitam admin OU dono do canal da série alvo.
  async uploadPortalImage(file: File, seriesId: string): Promise<string> {
    const formData = new FormData();
    formData.append('image', file);
    formData.append('seriesId', seriesId);
    const response = await this.fetchAutenticado(`${API_URL}/bunny/upload-image`, {
      method: 'POST',
      body: formData,
    });
    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      throw new Error(err.error || `Erro ao fazer upload: ${response.status}`);
    }
    const data = await response.json();
    return data.url;
  }

  async uploadPortalImagesBatch(files: File[], seriesId: string): Promise<{ results: Array<{ success: boolean; filename: string; index: number; url?: string; error?: string }>; successCount: number; failCount: number; total: number }> {
    const formData = new FormData();
    files.forEach(f => formData.append('images', f));
    formData.append('seriesId', seriesId);
    const response = await this.fetchAutenticado(`${API_URL}/bunny/upload-image-batch`, {
      method: 'POST',
      body: formData,
    });
    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      throw new Error(err.error || `Erro ao fazer upload em lote: ${response.status}`);
    }
    return response.json();
  }

  // ─── Fase 7, frente A: envio da pasta do episódio em partes ────────────────
  // Rota routes/envioEpisodio.js. Um pedido por parte (até tamanhoMaximoParte),
  // nunca o episódio inteiro de uma vez. Quem orquestra: utils/envioPasta.ts.
  async getEnvioEpisodioConfig() {
    return this.request<EnvioConfig>('/envio-episodio/config');
  }

  async iniciarEnvioEpisodio(episodeId: string, arquivos: Array<{ nome: string; largura?: number; altura?: number; tamanho: number }>) {
    return this.request<EnvioIniciado>(`/envio-episodio/${episodeId}/iniciar`, {
      method: 'POST',
      body: JSON.stringify({ arquivos }),
    });
  }

  /**
   * Uma parte: um campo por arquivo, nome do campo = chave. Erro com
   * `status` e, quando o servidor manda, `falhas` (chaves que não chegaram ao
   * Bunny: só elas precisam de nova tentativa) e `recusados`. Erro de rede
   * sai sem `status`.
   */
  async enviarParteEpisodio(envioId: string, itens: Array<{ chave: string; blob: Blob; nome: string }>, opcoes: { sinal?: AbortSignal } = {}): Promise<{ recebidos: number; total: number }> {
    const formData = new FormData();
    for (const it of itens) formData.append(it.chave, it.blob, it.nome);
    // `sinal`: quem orquestra (utils/envioPasta.ts) aborta a parte que passou
    // do tempo ou o envio cancelado; sem isso um pedido parado ficava para sempre.
    const response = await this.fetchAutenticado(`${API_URL}/envio-episodio/${envioId}/partes`, {
      method: 'POST',
      body: formData,
      ...(opcoes.sinal ? { signal: opcoes.sinal } : {}),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error: any = new Error(body.error || `Erro ${response.status}`);
      error.status = response.status;
      if (Array.isArray(body.falhas)) error.falhas = body.falhas;
      if (Array.isArray(body.recusados)) error.recusados = body.recusados;
      throw error;
    }
    return body;
  }

  async concluirEnvioEpisodio(envioId: string) {
    return this.request<{ episode: any; totalPaineis: number; apagadosDoBunny: number; naoApagados: string[] }>(`/envio-episodio/${envioId}/concluir`, { method: 'POST' });
  }

  async cancelarEnvioEpisodio(envioId: string) {
    return this.request<{ cancelado: boolean }>(`/envio-episodio/${envioId}`, { method: 'DELETE' });
  }

  // ─── Fase 7, frente A, item 6: edição dos painéis um a um ──────────────────
  // Rota routes/edicaoPaineis.js (dono em rascunho, ou admin). O painel é
  // achado pelo _id; cada pedido grava só o painel dele.
  async getPaineisEdicao(episodeId: string) {
    return this.request<{
      episodeId: string; modo: string; podeEditar: boolean; motivo: string | null;
      panels: any[]; alturaMaxima: number; tamanhoMaximoArquivo: number; revisao?: any;
    }>(`/edicao-paineis/${episodeId}`);
  }

  async apagarPaineisEdicao(episodeId: string, paineis: string[]) {
    return this.request<{ removidos: string[]; totalPaineis: number; apagadosDoBunny: number; naoApagados: string[] }>(
      `/edicao-paineis/${episodeId}/apagar`, { method: 'POST', body: JSON.stringify({ paineis }) });
  }

  /** PUT multipart de UM arquivo (campo "arquivo"); erro com `status`, como o envio em partes. */
  private async enviarArquivoDePainel(caminho: string, arquivo: Blob, nome: string): Promise<{ panel: any }> {
    const formData = new FormData();
    formData.append('arquivo', arquivo, nome);
    const response = await this.fetchAutenticado(`${API_URL}${caminho}`, { method: 'PUT', body: formData });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error: any = new Error(body.error || `Erro ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return body;
  }

  async trocarImagemPainel(episodeId: string, painelId: string, arquivo: File) {
    return this.enviarArquivoDePainel(`/edicao-paineis/${episodeId}/paineis/${painelId}/imagem`, arquivo, arquivo.name || 'painel');
  }

  async trocarBalaoPainel(episodeId: string, painelId: string, idioma: string, arquivo: File) {
    return this.enviarArquivoDePainel(`/edicao-paineis/${episodeId}/paineis/${painelId}/baloes/${idioma}`, arquivo, arquivo.name || 'balao.png');
  }

  async removerBalaoPainel(episodeId: string, painelId: string, idioma: string) {
    return this.request<{ panel: any; removido: boolean }>(`/edicao-paineis/${episodeId}/paineis/${painelId}/baloes/${idioma}`, { method: 'DELETE' });
  }

  // ─── Fase 7, frente A, item 9: vídeo do episódio de V-Show e Anicom ────────
  // routes/portal.js. O arquivo vai do navegador direto ao Bunny Stream
  // (utils/envioVideoTus.ts); aqui só a autorização e o estado do vídeo.
  async autorizarEnvioVideo(episodeId: string, dados: { tamanho?: number; tipo?: string; renovar?: boolean } = {}) {
    return this.request<AutorizacaoEnvioVideo>(`/portal/episodios/${episodeId}/video/autorizacao`, { method: 'POST', body: JSON.stringify(dados) });
  }

  async getEstadoVideoEpisodio(episodeId: string) {
    return this.request<EstadoVideoEpisodio>(`/portal/episodios/${episodeId}/video`);
  }

  // ─── Fase 7, frente A, item 7: edição de episódio publicado (lado do autor) ─
  // routes/portal.js. A edição nasce sozinha na 1a mudança da grade ou no
  // reenvio da pasta; aqui o autor vê o estado, envia para aprovação e desiste.
  async getPortalRevisoes(seriesId: string) {
    return this.request<{ revisoes: RevisaoResumo[] }>(`/portal/series/${seriesId}/revisoes`);
  }

  async enviarRevisaoEpisodio(episodeId: string) {
    return this.request<{ revisao: RevisaoResumo }>(`/portal/episodios/${episodeId}/revisao/enviar`, { method: 'POST' });
  }

  // ─── Fase 8, item 1: edição de obra no ar e de capítulo de vídeo no ar ────
  // Rotas em routes/portal.js (/api/portal/edicoes). `alvo` na URL: 'obras'
  // ou 'episodios'. Capas e legendas por idioma da edição usam as rotas de
  // sempre (enviarMidiaIdioma/removerMidiaIdioma), que devolvem `edicao`.
  async getPortalEdicoes(seriesId: string) {
    return this.request<{ edicoes: EdicaoResumo[] }>(`/portal/series/${seriesId}/edicoes`);
  }

  async salvarEdicaoTexto(alvo: 'obras' | 'episodios', id: string, campos: { title?: string; description?: string }) {
    return this.request<{ edicao: EdicaoResumo }>(`/portal/edicoes/${alvo}/${id}`, { method: 'PUT', body: JSON.stringify(campos) });
  }

  async enviarCapaDaEdicao(alvo: 'obras' | 'episodios', id: string, file: File): Promise<{ edicao: EdicaoResumo }> {
    const form = new FormData();
    form.append('arquivo', file);
    const response = await this.fetchAutenticado(`${API_URL}/portal/edicoes/${alvo}/${id}/capa`, { method: 'PUT', body: form });
    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      throw new Error(err.error || `Erro ${response.status}`);
    }
    return response.json();
  }

  async desfazerCapaDaEdicao(alvo: 'obras' | 'episodios', id: string) {
    return this.request<{ edicao: EdicaoResumo }>(`/portal/edicoes/${alvo}/${id}/capa`, { method: 'DELETE' });
  }

  async enviarEdicao(alvo: 'obras' | 'episodios', id: string) {
    return this.request<{ edicao: EdicaoResumo }>(`/portal/edicoes/${alvo}/${id}/enviar`, { method: 'POST' });
  }

  async descartarEdicao(alvo: 'obras' | 'episodios', id: string) {
    return this.request<{ descartada: boolean; apagadosDoBunny: number }>(`/portal/edicoes/${alvo}/${id}`, { method: 'DELETE' });
  }

  // ─── Excluir capítulo e obra pelo autor (retorno do cliente em 27/11/2026) ──
  // Rotas DELETE em routes/portal.js. Em PUBLICADO o servidor exige o título
  // digitado (`confirmacao`): sem ele responde 400 com `exigeConfirmacao`.
  async excluirPortalEpisodio(episodeId: string, confirmacao?: string) {
    return this.request<ExclusaoDoAutor>(`/portal/episodios/${episodeId}`, {
      method: 'DELETE',
      ...(confirmacao ? { body: JSON.stringify({ confirmacao }) } : {}),
    });
  }

  async excluirPortalSerie(seriesId: string, confirmacao?: string) {
    return this.request<ExclusaoDoAutor>(`/portal/series/${seriesId}`, {
      method: 'DELETE',
      ...(confirmacao ? { body: JSON.stringify({ confirmacao }) } : {}),
    });
  }

  async descartarRevisaoEpisodio(episodeId: string) {
    return this.request<{ descartada: boolean; apagadosDoBunny: number }>(`/portal/episodios/${episodeId}/revisao`, { method: 'DELETE' });
  }

  // ─── Fase 5 Bloco 1, Task 10: canal público (leitor) ───────────────────────
  // GET /api/channels/:id — shape pinado: followersCount (número) + isFollowing
  // (bool, false se anônimo), SEM o array followers[] (dado pessoal). Público
  // (optionalAuth no backend) — funciona sem token.
  async getChannel(id: string) {
    return this.request<{
      _id: string; name: string; description?: string | null;
      avatar?: string | null; banner?: string | null; isActive: boolean;
      followersCount: number; isFollowing: boolean;
      ownerId?: { _id: string; nome: string; avatar?: string } | string | null;
    }>(`/channels/${id}`);
  }

  // Shape real de routes/channels.js: { success, followers } — followers é a
  // CONTAGEM atualizada (não a lista), já pronta para reconciliar o otimismo
  // da UI depois da resposta do servidor.
  async followChannel(id: string) {
    return this.request<{ success: boolean; followers: number }>(`/channels/${id}/follow`, { method: 'POST' });
  }

  async unfollowChannel(id: string) {
    return this.request<{ success: boolean; followers: number }>(`/channels/${id}/follow`, { method: 'DELETE' });
  }

  // ─── Fase 5 Bloco 1, Task 10: admin — Fila de Aprovação ────────────────────
  // Shape real de routes/adminPortal.js: lista FLAT com `tipo: 'series'|'episode'`.
  // `naoClassificadas` (Fase 5 Bloco 2, Task 6): contagem para o badge do
  // AdminDashboard — MESMA resposta, sem rota dedicada.
  // `curadoria` (Fase 5 Bloco 3, Task 7) alimenta o badge "Curadoria N" do
  // AdminDashboard pela MESMA request — é OPCIONAL no tipo porque o backend
  // degrada para o objeto zerado (e, num deploy antigo, nem manda o campo)
  // quando a leitura da curadoria falha: a Fila de Aprovação é código do
  // Bloco 1 em produção e nunca cai por causa deste bloco
  // (routes/adminPortal.js:195-220). O item de série ganhou
  // `removidaPelaCuradoria` — como `itens` é `any[]` aqui, o campo é
  // declarado onde é lido (AprovacoesPanel.ItemAprovacao).
  async getAdminAprovacoes() {
    return this.request<{
      itens: any[];
      naoClassificadas: number;
      curadoria?: { abertos: number; graves: number };
    }>('/admin/aprovacoes');
  }

  // genre/tags/content_rating são OPCIONAIS na leitura do backend (que usa o
  // que já está salvo na série quando o campo não vem no body), mas
  // content_rating final é OBRIGATÓRIO para aprovar (Fase 5 Bloco 2, Task 6
  // — 400 "Classificação etária é obrigatória para aprovar" sem ele).
  async aprovarSerieAdmin(id: string, data: { genre?: string; tags?: string[]; content_rating?: 'kids' | 'teen' | 'young' | '' } = {}) {
    return this.request<any>(`/admin/aprovacoes/series/${id}/aprovar`, { method: 'POST', body: JSON.stringify(data) });
  }

  async aprovarEpisodioAdmin(id: string) {
    return this.request<any>(`/admin/aprovacoes/episodes/${id}/aprovar`, { method: 'POST' });
  }

  // Frente A, item 8: o episódio enviado para aprovação, inteiro, para o
  // moderador ler no WebtoonReader (rota só de admin, routes/adminPortal.js).
  async getLeituraAprovacao(id: string) {
    return this.request<any>(`/admin/aprovacoes/episodes/${id}/leitura`);
  }

  // Frente A, item 7: edição de episódio PUBLICADO na fila (`tipo: 'revisao'`,
  // `id` = id do episódio). Ler no leitor e aprovar; devolver usa a rota
  // genérica logo abaixo, com tipo 'revisao'.
  async getLeituraRevisao(id: string) {
    return this.request<any>(`/admin/aprovacoes/revisoes/${id}/leitura`);
  }

  async aprovarRevisaoAdmin(id: string) {
    return this.request<any>(`/admin/aprovacoes/revisoes/${id}/aprovar`, { method: 'POST' });
  }

  // Fase 8, item 1: edição de obra no ar ou de capítulo de vídeo no ar
  // (`tipo: 'edicao'`). Devolver usa a rota genérica, com tipo 'edicao'.
  async aprovarEdicaoAdmin(id: string) {
    return this.request<any>(`/admin/aprovacoes/edicoes/${id}/aprovar`, { method: 'POST' });
  }

  // tipo aceita 'series' | 'episode' | 'episodes' (o backend normaliza o
  // plural — ver routes/adminPortal.js) — a UI sempre manda o `item.tipo`
  // devolvido por getAdminAprovacoes, que já é singular.
  async devolverAprovacao(tipo: 'series' | 'episode' | 'episodes' | 'revisao' | 'edicao', id: string, texto: string) {
    return this.request<{ success: boolean; mensagem: any }>(`/admin/aprovacoes/${tipo}/${id}/devolver`, {
      method: 'POST',
      body: JSON.stringify({ texto }),
    });
  }

  // ─── Fase 5 Bloco 1, Task 10: admin — form de canal ────────────────────────
  // PUT /api/channels/:id, branch admin: ownerEmail transfere a titularidade
  // (404 se o e-mail não corresponde a nenhum usuário — routes/channels.js).
  async updateChannelAdmin(id: string, data: Partial<{ name: string; description: string; avatar: string; banner: string; ownerEmail: string }>) {
    return this.request<any>(`/channels/${id}`, { method: 'PUT', body: JSON.stringify(data) });
  }

  async desativarCanal(id: string) {
    return this.request<any>(`/channels/${id}/desativar`, { method: 'POST' });
  }

  // Fase 5 Bloco 2, Task 8: inverso de desativarCanal — NÃO desarquiva
  // nenhuma thread de MensagemPortal (a arquivada é do ex-dono; o dono atual
  // tem a própria thread vigente) — ver routes/channels.js.
  async reativarCanal(id: string) {
    return this.request<any>(`/channels/${id}/reativar`, { method: 'POST' });
  }

  // ─── Fase 5 Bloco 1, Task 10: admin — mensagens por canal ──────────────────
  // Shape real de routes/adminPortal.js: threads agrupadas (vigente primeiro,
  // depois arquivadas da mais recente para a mais antiga).
  async getAdminMensagensCanal(canalId: string) {
    return this.request<{ canalId: string; threads: any[] }>(`/admin/mensagens/${canalId}`);
  }

  async sendAdminMensagem(canalId: string, data: { texto: string; refTipo?: 'series' | 'episode'; refId?: string }) {
    return this.request<any>(`/admin/mensagens/${canalId}`, { method: 'POST', body: JSON.stringify(data) });
  }

  // ─── Fase 5 Bloco 2, Task 7: "Classificação etária e Preferências de
  // conteúdo" + PIN de proteção (Conta do leitor) ──────────────────────────
  // Shapes reais de routes/parental.js. `vocabulario` do GET é a fonte ÚNICA
  // dos slugs para os toggles do leitor (canal pinado pela spec — NUNCA o
  // import direto de utils/tagsVocabulario.json aqui, esse é o canal dos
  // chips do admin/portal).
  async getParental() {
    return this.request<{
      classificacaoEtaria: 'kids' | 'teen' | 'young';
      tagsBloqueadas: string[];
      temPin: boolean;
      vocabulario: { slug: string; rotuloPt: string }[];
    }>('/parental');
  }

  // `pin` só é enviado quando temPin — e sempre como STRING (um PIN
  // "001234" numérico perderia os zeros à esquerda e o backend recusa
  // number com 401 "PIN obrigatório", ver ledger da T3, achado #5).
  // `retryAuthOn401=false`: ver comentário de `request()` acima.
  async updateParental(data: { classificacaoEtaria?: 'kids' | 'teen' | 'young'; tagsBloqueadas?: string[]; pin?: string }) {
    return this.request<{ classificacaoEtaria: 'kids' | 'teen' | 'young'; tagsBloqueadas: string[]; temPin: boolean }>(
      '/parental',
      { method: 'PUT', body: JSON.stringify(data) },
      false,
      false,
    );
  }

  // novoPin (definir/trocar) | pinAtual+novoPin (trocar) | pinAtual+remover (remover).
  async setParentalPin(data: { novoPin?: string; pinAtual?: string; remover?: boolean }) {
    return this.request<{ temPin: boolean }>('/parental/pin', { method: 'POST', body: JSON.stringify(data) }, false, false);
  }

  // Conta local exige `password` (mesma prova de identidade da exclusão de
  // conta); conta social manda undefined — vira body `{}` (a rota não checa
  // senha pra quem não tem uma, ver routes/parental.js).
  async recuperarPin(password?: string) {
    return this.request<{ message: string }>(
      '/parental/pin/recuperar',
      { method: 'POST', body: JSON.stringify(password ? { password } : {}) },
      false,
      false,
    );
  }

  async confirmarRecuperacaoPin(token: string) {
    return this.request<{ message: string }>('/parental/pin/recuperar/confirmar', { method: 'POST', body: JSON.stringify({ token }) });
  }

  // ─── Fase 5 Bloco 3: sinalização de conteúdo (leitor) ─────────────────────
  // Shapes reais de routes/sinalizacao.js. Nunca devolvem contagens (regra 8
  // do Vin) — só o estado do PRÓPRIO usuário.
  async getMinhaSinalizacao(seriesId: string) {
    return this.request<{ jaSinalizada: boolean; motivo: string | null }>(`/content/series/${seriesId}/sinalizacao`);
  }

  async sinalizarSerie(seriesId: string, data: { motivo: string; descricao?: string }) {
    return this.request<{ jaSinalizada: boolean }>(`/content/series/${seriesId}/sinalizar`, { method: 'POST', body: JSON.stringify(data) });
  }

  // ─── Fase 5 Bloco 3, Task 7: Fila de Revisão (admin) ──────────────────────
  // Shapes reais de routes/adminCuradoria.js. As 4 ações respondem 409 quando
  // outro curador já fechou/reivindicou o caso — quem chama trata pelo
  // `error.status` (construirErro acima o preenche) e RECARREGA a fila.
  async getAdminCuradoria(status: 'abertos' | 'fechado' = 'abertos') {
    return this.request<{ casos: any[]; total: number; graves: number }>(`/admin/curadoria?status=${status}`);
  }

  // As três ações que FECHAM o caso devolvem `avisoArtista`: o resultado do
  // aviso de fechamento, gravado no caso pelo backend. `!== 'enviado'` não é
  // erro — a decisão valeu — mas o curador precisa saber que o artista ficou
  // sem a mensagem (regra 7 do Vin) e avisá-lo pela aba Canais.
  async curadoriaAprovar(casoId: string, data: { observacao?: string; abuso?: boolean } = {}) {
    return this.request<{ caso: any; avisoArtista: string }>(`/admin/curadoria/${casoId}/aprovar`, { method: 'POST', body: JSON.stringify(data) });
  }

  async curadoriaReclassificar(casoId: string, data: { content_rating: 'kids' | 'teen' | 'young'; observacao?: string }) {
    return this.request<{ caso: any; avisoArtista: string }>(`/admin/curadoria/${casoId}/reclassificar`, { method: 'POST', body: JSON.stringify(data) });
  }

  async curadoriaSolicitarCorrecao(casoId: string, data: { texto: string }) {
    return this.request<{ caso: any }>(`/admin/curadoria/${casoId}/solicitar-correcao`, { method: 'POST', body: JSON.stringify(data) });
  }

  async curadoriaRemover(casoId: string, data: { motivo: string; observacao?: string }) {
    return this.request<{ caso: any; avisoArtista: string }>(`/admin/curadoria/${casoId}/remover`, { method: 'POST', body: JSON.stringify(data) });
  }
}

export const api = ApiService.getInstance();
