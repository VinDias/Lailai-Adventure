
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const dotenv = require('dotenv');
const path = require('path');
const fs = require('fs');
const Sentry = require("@sentry/node");

// Configurações Iniciais
dotenv.config();
const mongoose = require('mongoose');

// `conexaoMongo` é a MESMA promise reaproveitada mais abaixo (perto do
// app.listen, Fase 5 Bloco 2 Task 5 — fix round) pra gatear o boot no
// backfill parental sem duplicar a lógica de conexão aqui em cima.
const conexaoMongo = mongoose.connect(process.env.MONGO_URI || 'mongodb://localhost:27017/lorflux');

conexaoMongo
  .then(() => {
    console.log('✅ MongoDB conectado');
    // Fase 4, Bloco 4 (algoritmo): varredura periódica de 24h + varredura
    // inicial se houver SeriesScore ausente/velho (ver
    // services/recommendationService.js). Fire-and-forget e isolado nesta
    // própria promise (não retornado, não encadeado no .catch abaixo) —
    // uma falha aqui NUNCA pode derrubar o boot do servidor. A guarda
    // `NODE_ENV === 'test'` já está dentro do serviço: testes que fazem
    // `require('server')` não ganham timer.
    require('./services/recommendationService')
      .iniciarVarreduraPeriodica()
      .catch(err => console.error('[Algoritmo] Falha ao iniciar varredura periodica', err));
    // Fase 5 Bloco 3: reavaliação diária das sinalizações pendentes (contas
    // que completaram a idade mínima) — mesmas guardas da varredura acima.
    require('./services/curadoriaService').iniciarReavaliacaoPeriodica();

    // Fase 6: assinatura vencida deixa de ser Premium mesmo se o aviso do
    // Stripe ou da Play se perder — com o Premium barrando conteudo, estado
    // pendurado no banco viraria acesso pago de graca.
    require('./services/assinaturaExpiracaoService').iniciarVarreduraDeAssinaturas();
    // Fase 6 T6: resumo semanal de novidades para quem aceitou receber. A
    // varredura e de hora em hora e so age na segunda de manha (UTC) — o
    // processo reinicia a cada deploy, entao um timer de 7 dias nunca
    // disparava; a idempotencia vem do indice unico de EnvioNovidades.
    require('./services/novidadesService').iniciarResumoSemanal();
    // Fase 7 frente C: aviso de 15 dias antes de obra licenciada sair do catalogo
    // (quem comprou o bilhete). Nao despublica nada.
    require('./services/bilheteService').iniciarAvisoDeSaida();
    // Fase 8, item 2: vídeo do anúncio convertendo sem aviso do Bunny (webhook
    // perdido) é conferido, e o vídeo não salvo sai do Bunny. A cada 10 min.
    require('./services/anuncioVideoService').iniciarVarreduraDosVideos();
    // Anúncios de antes do formato (banner ou tela cheia) são classificados
    // pela proporção da imagem. Baixa imagem: não segura a subida.
    if (process.env.NODE_ENV !== 'test') require('./services/anuncioFormatoService').classificarNaSubida();
  })
  .catch(err => {
    console.error('❌ Erro ao conectar MongoDB:', err);
    process.exit(1);
  });

// 0. PROTEÇÃO CONTRA CRASH E VALIDAÇÃO DE AMBIENTE
process.on("unhandledRejection", err => {
  console.error("Unhandled Rejection:", err);
});

process.on("uncaughtException", err => {
  console.error("Uncaught Exception:", err);
});

if (!process.env.NODE_ENV) {
  throw new Error("NODE_ENV not defined. Please check your environment configuration.");
}

if (process.env.NODE_ENV === "production" && process.env.DEBUG === "true") {
  throw new Error("DEBUG mode cannot run in production environment for security reasons.");
}

const app = express();
const PORT = process.env.PORT || 3000;
const isProduction = process.env.NODE_ENV === 'production';

// 1. COMPATIBILIDADE COM NGINX (PROXY REVERSO)
app.set("trust proxy", 1);

// Importação de Modelos e Utils
const logger = require("./utils/logger");
const upload = require("./middlewares/uploadConfig");
const verifyToken = require("./middlewares/verifyToken");
const requireAdmin = require("./middlewares/requireAdmin");
const videoQueue = require("./queues/videoQueue");
const { createContentFolder } = require("./utils/storageManager");
const { createContentSchema } = require("./validators/contentValidator");
const RefreshToken = require("./models/RefreshToken");
const AdminLog = require("./models/AdminLog");
const verifyMediaToken = require("./middlewares/verifyMediaToken");
const sanitizeMongo = require("./middlewares/sanitizeMongo");
const { setAuthCookies, clearAuthCookies } = require("./utils/authCookies");
const { isValidEmail, isNonEmptyString, validatePassword } = require("./validators/authValidator");
const User = require("./models/User");

// 2. MONITORAMENTO DE ERROS (SENTRY PROFISSIONAL)
if (process.env.SENTRY_DSN) {
  Sentry.init({ 
    dsn: process.env.SENTRY_DSN,
    tracesSampleRate: 1.0,
    environment: process.env.NODE_ENV || 'development'
  });
  app.use(Sentry.Handlers.requestHandler());
}

// 3. HEALTHCHECK SISTEM
app.get("/health", async (req, res) => {
  res.json({
    status: "ok",
    uptime: process.uptime(),
    timestamp: Date.now(),
    env: process.env.NODE_ENV
  });
});

// 4. CONFIGURAÇÃO SEGURA DE CORS
// Em produção apenas origens explícitas são aceitas; localhost só fora de produção.
const allowedOrigins = [
  process.env.FRONTEND_URL,
  "https://lorflux.com",
  "https://www.lorflux.com",
];
if (!isProduction) {
  allowedOrigins.push("http://localhost:5173", "http://localhost:3000");
}
const allowedOriginSet = new Set(allowedOrigins.filter(Boolean));
app.use(cors({
  origin: (origin, callback) => {
    // Requisições sem Origin (apps nativos, curl, health checks) são permitidas.
    if (!origin || allowedOriginSet.has(origin)) return callback(null, true);
    callback(new Error('CORS: origem não permitida'));
  },
  credentials: true
}));

// 5. PROTEÇÃO EXTRA STRIPE WEBHOOK (DEVE VIR ANTES DO express.json)
// Só o /webhook precisa do body raw para validar a assinatura do Stripe.
// As demais rotas de /api/payment (create-checkout, status...) precisam do JSON parser
// e por isso são montadas depois dele em "10. DEMAIS ROTAS".
app.use("/api/payment/webhook", express.raw({ type: 'application/json' }));

// 6. SEGURANÇA E PERFORMANCE GLOBAL
app.disable("x-powered-by");

// Content-Security-Policy: defesa em profundidade contra XSS/clickjacking.
// Permite explicitamente Google AdSense, Google Fonts e mídia via CDN (Bunny).
const GOOGLE_ADS = [
  "https://pagead2.googlesyndication.com",
  "https://*.googlesyndication.com",
  "https://*.google.com",
  "https://*.doubleclick.net",
  "https://*.googleadservices.com",
  "https://adservice.google.com",
];
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      defaultSrc: ["'self'"],
      baseUri: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'self'"],
      scriptSrc: ["'self'", "https://accounts.google.com", ...GOOGLE_ADS],
      scriptSrcAttr: ["'none'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com", "https://accounts.google.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com", "data:"],
      imgSrc: ["'self'", "data:", "blob:", "https:"],
      mediaSrc: ["'self'", "blob:", "https:"],
      connectSrc: ["'self'", "https:"],
      frameSrc: ["'self'", "https://accounts.google.com", "https://*.google.com", "https://*.doubleclick.net", "https://googleads.g.doubleclick.net"],
      workerSrc: ["'self'", "blob:"],
      ...(isProduction ? { upgradeInsecureRequests: [] } : {}),
    },
  },
  crossOriginResourcePolicy: { policy: "cross-origin" },
  // O popup do Google Sign-In (GIS) precisa conversar com a janela que o abriu;
  // o default "same-origin" do helmet quebraria o fluxo de login.
  crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
  // strict-origin-when-cross-origin: envia URL completa em same-origin,
  // só a origin em cross-origin HTTPS→HTTPS (necessário pro Bunny aceitar
  // o Referer e satisfazer Allowed domains + Block direct url file access),
  // e nada em HTTPS→HTTP. É o default WhatWG moderno.
  referrerPolicy: { policy: "strict-origin-when-cross-origin" },
  hsts: isProduction ? { maxAge: 31536000, includeSubDomains: true, preload: true } : false,
}));
app.use(compression());

// 7. RATE LIMITS
const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  // O Lorwriter grava sozinho enquanto o autor escreve (3 pedidos por gravação):
  // dentro deste teto, escrever bloquearia o site inteiro para o autor.
  skip: (req) => /^\/lorwriter(\/|$)/i.test(req.path),
  message: { error: "Muitas requisições originadas deste IP." }
});

const loginLimiter = process.env.NODE_ENV === 'test'
  ? (req, res, next) => next()
  : rateLimit({
      windowMs: 10 * 60 * 1000,
      max: 5,
      message: { error: "Muitas tentativas de login. Tente novamente em 10 minutos." }
    });

// Limita rotas sensíveis de conta (cadastro, recuperação e redefinição de
// senha; Fase 5 Bloco 2: recuperação de PIN) para mitigar brute-force de
// tokens, criação de contas em massa e email-bombing. Extraído para
// middlewares/accountLimiter.js — routes/parental.js reutiliza o MESMO
// limiter nas rotas de recuperação de PIN.
const accountLimiter = require('./middlewares/accountLimiter');

app.use("/api", globalLimiter);
app.use("/api/lorwriter", rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 3000,
  message: { error: "Muitas requisições originadas deste IP." }
}));

// 8. CONFIGURAÇÕES EXPRESS E PARSERS
app.use(cookieParser());
// Lorwriter (fase 8): o texto de um projeto chega a 5 milhoes de caracteres, mais
// que o teto global. So esta rota ganha o limite maior; o corpo ja lido nao e
// lido de novo pelo parser global abaixo.
app.use("/api/lorwriter", express.json({ limit: '7mb' }));
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

// Sanitização anti-NoSQL injection em body/query/params (após o parsing do JSON).
app.use(sanitizeMongo);

// 9. PROTEÇÃO ANTI-HOTLINK E ARQUIVOS ESTÁTICOS
app.use("/uploads/videos", verifyMediaToken, express.static(path.join(__dirname, "uploads/videos"), {
  dotfiles: "deny",
  index: false,
  maxAge: "7d"
}));

app.use("/uploads", express.static(path.join(__dirname, "uploads"), {
  dotfiles: "deny",
  index: false,
  maxAge: "7d"
}));

app.use("/thumbnails", express.static(path.join(__dirname, "uploads/thumbnails"), {
  maxAge: "30d"
}));

app.use("/api", (req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

// Middleware Global de Verificação de Conta Ativa (apenas em /api)
// Decodifica o token (cookie ou Bearer) e bloqueia contas desativadas mesmo
// que ainda possuam um access token válido (revogação efetiva em até 15 min).
app.use("/api", async (req, res, next) => {
  const token = req.cookies?.accessToken || (req.headers.authorization && req.headers.authorization.split(' ')[1]);
  if (!token || !process.env.JWT_SECRET) return next();
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (decoded?.id) {
      const u = await User.findById(decoded.id).select('isActive').lean();
      if (u && u.isActive === false) {
        return res.status(403).json({ error: "Sua conta foi desativada." });
      }
    }
  } catch (e) { /* token inválido/expirado: deixa a rota tratar */ }
  next();
});

// 10. DEMAIS ROTAS E ENDPOINTS
app.use("/api/payment", require("./routes/payment"));
// Fase 6 (T5): saiu de /mobile para /api/mobile. Fora do /api, a rota que
// valida comprovante de pagamento ficava fora do limitador de requisições
// (o `globalLimiter` é aplicado só em /api). Nada chamava o caminho antigo:
// o esqueleto nunca foi ligado no app, então a mudança não quebra cliente
// nenhum em campo.
app.use("/api/mobile", require("./routes/mobilePayment"));
app.use("/donation", require("./routes/donation"));
app.use("/api/admin/management", require("./routes/admin"));
app.use("/api/admin/users", require("./routes/adminManagement"));
app.use("/api/admin/ads", require("./routes/ads"));
app.use("/api/admin/colecoes", require("./routes/colecoesAdmin")); // Projeto 806283: moderação das coleções
app.use("/api/admin/royalties", require("./routes/royalties"));
// Portal do Ilustrador, lado do editor (Fase 5 Bloco 1, Task 6). Montado em
// /api/admin puro (não /api/admin/mensagens): a spec pina os caminhos como
// filhos diretos de /admin (/admin/mensagens/:canalId hoje, /admin/aprovacoes
// na Task 7) — routes/adminPortal.js define as rotas relativas a partir daqui.
app.use("/api/admin", require("./routes/adminPortal"));
app.use("/api/admin", require("./routes/adminCuradoria")); // Fase 5 Bloco 3: Fila de Revisao
app.use("/api/me", require("./routes/progress"));
app.use("/api/settings", require("./routes/settings"));
app.use("/api/bunny", require("./routes/bunnyWebhook"));
app.use("/api/envio-episodio", require("./routes/envioEpisodio")); // Fase 7 frente A: envio da pasta do episodio
app.use("/api/edicao-paineis", require("./routes/edicaoPaineis")); // Fase 7 frente A: edicao dos paineis um a um
app.use("/api/midia-idioma", require("./routes/midiaPorIdioma")); // Fase 7 frente B: legendas e capas por idioma
app.use("/api/lorwriter", require("./routes/lorwriter")); // Fase 8 frente 3: armazenamento do Lorwriter no servidor
app.use("/api/content", require("./routes/content"));
app.use("/api/content", require("./routes/sinalizacao")); // Fase 5 Bloco 3: sinalizar conteudo (leitor)
app.use("/api/channels", require("./routes/channels"));
app.use("/api/portal", require("./routes/portal"));
app.use("/api/favorites", require("./routes/favorites"));
app.use("/api/account", require("./routes/account"));
// Fase 5, Bloco 2 (Task 3): "Classificação etária e Preferências de
// conteúdo" + PIN de proteção. Todas as rotas exigem sessão (verifyToken
// dentro do próprio router).
app.use("/api/parental", require("./routes/parental"));
app.use("/api", require("./routes/push"));
app.use("/api/superreader", require("./routes/superReader"));
app.use("/api/bilhete", require("./routes/bilhete")); // Fase 7 frente C: Bilhete de Cinema
app.use("/api/colecoes", require("./routes/colecoes")); // Projeto 806283: coleções de obras e capítulos

// ADMIN METRICS — likes/dislikes por episódio
app.get('/api/admin/episodes/:id/metrics', verifyToken, requireAdmin, async (req, res) => {
  try {
    const Vote = require('./models/Vote');
    const [likes, dislikes] = await Promise.all([
      Vote.countDocuments({ episodeId: req.params.id, type: 'like' }),
      Vote.countDocuments({ episodeId: req.params.id, type: 'dislike' })
    ]);
    res.json({ likes, dislikes, total: likes + dislikes });
  } catch (err) {
    logger.error('[Admin] GET /admin/episodes/:id/metrics', err);
    res.status(500).json({ error: 'Erro ao buscar métricas.' });
  }
});

// LOGOUT SEGURO COM REVOGAÇÃO
app.post('/api/auth/logout', verifyToken, async (req, res) => {
  try {
    await RefreshToken.deleteMany({ userId: req.user.id });
    clearAuthCookies(res);
    res.json({ message: "Sessão encerrada com segurança em todos os dispositivos." });
  } catch (err) {
    logger.error("[Logout Error]", err);
    res.status(500).json({ error: "Erro ao processar logout." });
  }
});

// SESSÃO ATUAL — usado pelo frontend para restaurar a sessão sem guardar tokens
// no localStorage (os dados vêm do banco, refletindo role/premium atualizados).
app.get('/api/auth/me', verifyToken, async (req, res) => {
  try {
    const user = await User.findById(req.user.id)
      .select('email nome role isPremium premiumExpiresAt avatar isActive provider consent')
      .lean();
    if (!user || user.isActive === false) return res.status(401).json({ error: "Sessão inválida." });
    res.json({
      user: {
        id: user._id,
        email: user.email,
        nome: user.nome,
        role: user.role,
        isPremium: user.isPremium,
        premiumExpiresAt: user.premiumExpiresAt,
        avatar: user.avatar,
        provider: user.provider,
        consent: { marketing: !!(user.consent && user.consent.marketing) },
      },
    });
  } catch (err) {
    logger.error("[Auth/me Error]", err);
    res.status(500).json({ error: "Erro ao carregar sessão." });
  }
});

// UPLOAD ADMIN COM FILA E LOG DE AÇÕES
app.post('/api/admin/upload-content', verifyToken, requireAdmin, upload.fields([
  { name: "video", maxCount: 1 },
  { name: "thumbnail", maxCount: 1 },
  { name: "panels", maxCount: 120 }
]), async (req, res) => {
  try {
    const { error } = createContentSchema.validate(req.body);
    if (error) return res.status(400).json({ error: error.message });

    const { type, section, title } = req.body;

    if (type === "video" && req.files['video']) {
      const videoFile = req.files['video'][0];
      const folderPath = createContentFolder('videos', section, title);
      
      await videoQueue.add("process-video", {
        inputPath: videoFile.path,
        outputPath: folderPath
      });
      
      await AdminLog.create({
        adminId: req.user.id,
        action: "UPLOAD_VIDEO",
        targetId: title,
        details: { section, type }
      });

      logger.info(`[Admin] userId ${req.user.id} enviou vídeo: ${title}`);
    }

    res.json({ 
      success: true, 
      message: "Conteúdo recebido e enfileirado para processamento assíncrono.",
      status: "queued"
    });
  } catch (err) {
    logger.error("[Upload Error]", err);
    res.status(500).json({ error: "Erro interno ao processar upload." });
  }
});

// REGISTRO DE NOVO USUÁRIO
app.post('/api/auth/register', accountLimiter, async (req, res) => {
  try {
    const { email, password, nome, acceptedTerms } = req.body;
    if (!isValidEmail(email) || !isNonEmptyString(password) || !isNonEmptyString(nome)) {
      return res.status(400).json({ error: "Email, senha e nome são obrigatórios." });
    }
    const pwd = validatePassword(password);
    if (!pwd.valid) return res.status(400).json({ error: pwd.message });

    // LGPD: consentimento explícito aos Termos e à Política de Privacidade é
    // pré-requisito do tratamento de dados na criação da conta.
    if (acceptedTerms !== true) {
      return res.status(400).json({ error: "É necessário aceitar os Termos de Uso e a Política de Privacidade." });
    }

    const normalizedEmail = email.toLowerCase().trim();
    const existing = await User.findOne({ email: normalizedEmail });
    if (existing) {
      return res.status(409).json({ error: "Este email já está cadastrado." });
    }

    const bcrypt = require('bcrypt');
    const passwordHash = await bcrypt.hash(password, 12);

    const user = await User.create({
      email: normalizedEmail,
      passwordHash,
      nome: String(nome).trim().slice(0, 120),
      role: 'user',
      isPremium: false,
      isActive: true,
      provider: 'local',
      consent: {
        termsAcceptedAt: new Date(),
        privacyAcceptedAt: new Date(),
        ip: req.ip,
      },
    });

    const payload = { id: user._id, email: user.email, role: user.role, isPremium: false, premiumExpiresAt: null };
    const accessToken = jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: '15m' });
    const refreshToken = jwt.sign(payload, process.env.REFRESH_SECRET, { expiresIn: '7d' });

    await RefreshToken.create({ userId: user._id, token: refreshToken });
    setAuthCookies(res, { accessToken, refreshToken });

    logger.info(`Novo usuário registrado: ${require('./utils/pii').maskEmail(normalizedEmail)}`);

    // Envia e-mail de boas-vindas de forma assíncrona (não bloqueia a resposta)
    const { sendWelcome } = require('./services/emailService');
    sendWelcome(user).catch(err => logger.error('[Email] Falha ao enviar boas-vindas:', err.message));

    res.status(201).json({
      success: true,
      user: {
        id: user._id,
        email: user.email,
        nome: user.nome,
        role: user.role,
        isPremium: false
      },
      accessToken,
      refreshToken
    });
  } catch (err) {
    logger.error("[Register Error]", err);
    res.status(500).json({ error: "Erro ao criar conta." });
  }
});

// LOGIN COM BCRYPT E MONGODB
app.post('/api/auth/login', loginLimiter, async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!isNonEmptyString(email) || !isNonEmptyString(password)) {
      return res.status(400).json({ error: "Email e senha são obrigatórios." });
    }

    const user = await User.findOne({ email: email.toLowerCase().trim() });
    // Mesmo sem usuário, executa um compare "dummy" para mitigar timing/user enumeration.
    const bcrypt = require('bcrypt');
    if (!user || !user.passwordHash) {
      await bcrypt.compare(password, "$2b$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinv");
      return res.status(401).json({ error: "Credenciais inválidas." });
    }

    const isValid = await bcrypt.compare(password, user.passwordHash);
    if (!isValid) {
      return res.status(401).json({ error: "Credenciais inválidas." });
    }

    if (!user.isActive) {
      return res.status(403).json({ error: "Conta desativada." });
    }

    const payload = { id: user._id, email: user.email, role: user.role, isPremium: user.isPremium, premiumExpiresAt: user.premiumExpiresAt };
    const accessToken = jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: '15m' });
    const refreshToken = jwt.sign(payload, process.env.REFRESH_SECRET, { expiresIn: '7d' });

    await RefreshToken.create({ userId: user._id, token: refreshToken });
    setAuthCookies(res, { accessToken, refreshToken });

    logger.info(`Login realizado: ${require('./utils/pii').maskEmail(user.email)}`);
    res.json({
      success: true,
      user: {
        id: user._id,
        email: user.email,
        nome: user.nome,
        role: user.role,
        isPremium: user.isPremium,
        // Sem este campo, isPremiumActive() no cliente considera qualquer
        // isPremium=true como vitalício e premium expirado não vê anúncios
        // durante toda a sessão pós-login.
        premiumExpiresAt: user.premiumExpiresAt,
        avatar: user.avatar
      },
      accessToken,
      refreshToken
    });
  } catch (err) {
    logger.error("[Login Error]", err);
    res.status(500).json({ error: "Erro interno." });
  }
});

// LOGIN COM GOOGLE (Google Identity Services) — recebe o ID token emitido pelo
// botão do GIS, verifica a assinatura junto ao Google e cria/vincula a conta.
// Requer GOOGLE_CLIENT_ID no ambiente (o mesmo client ID usado no frontend);
// sem ele a rota fica dormente (503) e o botão nem aparece no app.
app.post('/api/auth/google', accountLimiter, async (req, res) => {
  try {
    if (!process.env.GOOGLE_CLIENT_ID) {
      return res.status(503).json({ error: "Login com Google não está configurado." });
    }
    const { credential } = req.body;
    if (!isNonEmptyString(credential)) {
      return res.status(400).json({ error: "Credencial do Google ausente." });
    }

    const { verifyGoogleIdToken } = require('./utils/googleTokenVerifier');
    let payload;
    try {
      payload = await verifyGoogleIdToken(credential, process.env.GOOGLE_CLIENT_ID);
    } catch {
      return res.status(401).json({ error: "Credencial do Google inválida." });
    }
    if (!payload || !payload.email || payload.email_verified !== true) {
      return res.status(401).json({ error: "E-mail do Google não verificado." });
    }

    const normalizedEmail = payload.email.toLowerCase().trim();
    let user = await User.findOne({ email: normalizedEmail });

    if (user) {
      if (!user.isActive) return res.status(403).json({ error: "Conta desativada." });
      // Vincula o Google a uma conta existente pelo e-mail (verificado pelo
      // Google). O login por e-mail/senha continua funcionando normalmente.
      let changed = false;
      if (!user.providerId) { user.providerId = payload.sub; changed = true; }
      if (!user.avatar && payload.picture) { user.avatar = payload.picture; changed = true; }
      if (changed) await user.save();
    } else {
      // Conta nova via Google. O aceite dos Termos/Privacidade é apresentado
      // junto ao botão ("Ao continuar com o Google, você aceita...") —
      // registrado aqui para a trilha de consentimento LGPD, como no cadastro.
      user = await User.create({
        email: normalizedEmail,
        nome: String(payload.name || normalizedEmail.split('@')[0]).trim().slice(0, 120),
        avatar: payload.picture || '',
        role: 'user',
        isPremium: false,
        isActive: true,
        provider: 'google',
        providerId: payload.sub,
        consent: {
          termsAcceptedAt: new Date(),
          privacyAcceptedAt: new Date(),
          ip: req.ip,
        },
      });
      logger.info(`Novo usuário via Google: ${require('./utils/pii').maskEmail(normalizedEmail)}`);
    }

    const tokenPayload = { id: user._id, email: user.email, role: user.role, isPremium: user.isPremium, premiumExpiresAt: user.premiumExpiresAt };
    const accessToken = jwt.sign(tokenPayload, process.env.JWT_SECRET, { expiresIn: '15m' });
    const refreshToken = jwt.sign(tokenPayload, process.env.REFRESH_SECRET, { expiresIn: '7d' });

    await RefreshToken.create({ userId: user._id, token: refreshToken });
    setAuthCookies(res, { accessToken, refreshToken });

    logger.info(`Login Google realizado: ${require('./utils/pii').maskEmail(user.email)}`);
    res.json({
      success: true,
      user: {
        id: user._id,
        email: user.email,
        nome: user.nome,
        role: user.role,
        isPremium: user.isPremium,
        premiumExpiresAt: user.premiumExpiresAt ?? null,
        avatar: user.avatar
      },
      accessToken,
      refreshToken
    });
  } catch (err) {
    logger.error("[Google Login Error]", err);
    res.status(500).json({ error: "Erro interno." });
  }
});

app.post('/api/auth/refresh-token', async (req, res) => {
  // Aceita o token via cookie httpOnly (preferencial) ou body (compat. legado/mobile).
  const refreshToken = req.cookies?.refreshToken || req.body?.refreshToken;
  // Defesa contra NoSQL injection: o token DEVE ser uma string.
  if (typeof refreshToken !== 'string' || refreshToken.length === 0) {
    return res.status(401).json({ error: "Refresh token ausente." });
  }

  const stored = await RefreshToken.findOne({ token: refreshToken });
  if (!stored) return res.status(403).json({ error: "Token revogado ou inexistente." });

  try {
    const verified = jwt.verify(refreshToken, process.env.REFRESH_SECRET);

    // Revalida o estado atual do usuário (conta ativa, role e premium do banco).
    const user = await User.findById(verified.id).select('email role isPremium premiumExpiresAt isActive').lean();
    if (!user || user.isActive === false) {
      await RefreshToken.deleteOne({ _id: stored._id });
      clearAuthCookies(res);
      return res.status(403).json({ error: "Sessão inválida." });
    }

    // Rotação de refresh token: invalida o antigo e emite um novo.
    const payload = { id: verified.id, email: user.email, role: user.role, isPremium: user.isPremium, premiumExpiresAt: user.premiumExpiresAt };
    const newAccessToken = jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: '15m' });
    const newRefreshToken = jwt.sign(payload, process.env.REFRESH_SECRET, { expiresIn: '7d' });

    await RefreshToken.deleteOne({ _id: stored._id });
    await RefreshToken.create({ userId: verified.id, token: newRefreshToken });
    setAuthCookies(res, { accessToken: newAccessToken, refreshToken: newRefreshToken });

    res.json({ accessToken: newAccessToken });
  } catch (err) {
    res.status(403).json({ error: "Refresh token expirado." });
  }
});

// ESQUECI MINHA SENHA — gera token e envia e-mail
app.post('/api/auth/forgot-password', accountLimiter, async (req, res) => {
  try {
    const { email } = req.body;
    if (!isNonEmptyString(email)) return res.status(400).json({ error: 'E-mail obrigatório.' });

    const user = await User.findOne({ email: email.toLowerCase().trim() });
    // Sempre responde 200 para não revelar se o e-mail existe
    if (!user) return res.json({ message: 'Se o e-mail estiver cadastrado, você receberá um link em breve.' });

    const crypto = require('crypto');
    const PasswordResetToken = require('./models/PasswordResetToken');

    await PasswordResetToken.deleteMany({ userId: user._id });
    const token = crypto.randomBytes(32).toString('hex');
    await PasswordResetToken.create({ userId: user._id, token });

    const resetUrl = `${process.env.FRONTEND_URL || 'http://localhost:5173'}/redefinir-senha?token=${token}`;
    const { sendPasswordReset } = require('./services/emailService');
    await sendPasswordReset(user, resetUrl);

    res.json({ message: 'Se o e-mail estiver cadastrado, você receberá um link em breve.' });
  } catch (err) {
    logger.error('[ForgotPassword]', err);
    res.status(500).json({ error: 'Erro ao processar solicitação.' });
  }
});

// REDEFINIR SENHA — valida token e salva nova senha
app.post('/api/auth/reset-password', accountLimiter, async (req, res) => {
  try {
    const { token, password } = req.body;
    // Defesa contra NoSQL injection: token e senha DEVEM ser strings.
    if (typeof token !== 'string' || token.length === 0 || !isNonEmptyString(password)) {
      return res.status(400).json({ error: 'Token e nova senha são obrigatórios.' });
    }
    const pwd = validatePassword(password);
    if (!pwd.valid) return res.status(400).json({ error: pwd.message });

    const PasswordResetToken = require('./models/PasswordResetToken');
    const stored = await PasswordResetToken.findOne({ token });
    if (!stored) return res.status(400).json({ error: 'Link inválido ou expirado.' });

    const bcrypt = require('bcrypt');
    const passwordHash = await bcrypt.hash(password, 12);
    await User.findByIdAndUpdate(stored.userId, { passwordHash });
    await PasswordResetToken.deleteMany({ userId: stored.userId });
    await RefreshToken.deleteMany({ userId: stored.userId.toString() });

    res.json({ message: 'Senha redefinida com sucesso.' });
  } catch (err) {
    logger.error('[ResetPassword]', err);
    res.status(500).json({ error: 'Erro ao redefinir senha.' });
  }
});

// Handlers de Erro Sentry
if (process.env.SENTRY_DSN) {
  app.use(Sentry.Handlers.errorHandler());
}

// 11. FRONTEND STATIC SERVING & FALLBACK
// Lorwriter (Fase 8, frente 3): build do repositório dele (`npm run build:lorflux`)
// copiado para lorwriter-dist/. Vem antes do fallback da Lorflux, que senão
// abriria a própria Lorflux dentro da moldura do Meu Estúdio.
const LORWRITER_DIST = process.env.LORWRITER_DIST || path.join(__dirname, "lorwriter-dist");
app.use("/lorwriter/assets", express.static(path.join(LORWRITER_DIST, "assets"), { immutable: true, maxAge: "1y", fallthrough: true }), (req, res) => {
  res.status(404).type("text").send("Arquivo não encontrado.");
});
app.get(/^\/lorwriter(\/.*)?$/, (req, res) => {
  const index = path.join(LORWRITER_DIST, "index.html");
  if (!fs.existsSync(index)) return res.status(503).type("text").send("Lorwriter indisponível.");
  res.set("Cache-Control", "no-cache");
  res.sendFile(index, { cacheControl: false });
});
// Projeto 806283: o link da coleção (/colecao/:id) sai com as tags Open Graph da
// própria coleção, para o card do WhatsApp, Instagram, X e Facebook mostrar a
// capa e o título. Só esta rota; o resto do SPA continua igual. Antes do
// express.static e com a mesma ordem dele: frontend-dist antes de dist.
require("./utils/metaColecao").registrar(app, __dirname);
app.use(express.static(path.join(__dirname, "frontend-dist")));
app.use(express.static(path.join(__dirname, 'dist')));

// Páginas públicas exigidas pela Google Play (URLs limpas, sem .html)
const sendStaticPage = (file) => (req, res) => {
  const fd = path.join(__dirname, "frontend-dist", file);
  if (fs.existsSync(fd)) return res.sendFile(fd);
  res.sendFile(path.join(__dirname, 'dist', file));
};
app.get('/privacidade', sendStaticPage('privacidade.html'));
app.get('/termos', sendStaticPage('termos.html'));

app.get('*', (req, res, next) => {
  if (req.path.startsWith("/api") || req.path.startsWith("/health")) return next();
  
  // Tenta servir index.html do frontend-dist primeiro
  const frontendPath = path.join(__dirname, "frontend-dist", "index.html");
  if (fs.existsSync(frontendPath)) {
    return res.sendFile(frontendPath);
  }
  
  // Fallback para pasta dist original
  res.sendFile(path.join(__dirname, 'dist', 'index.html'));
});

// 12. HANDLER GLOBAL DE ERROS (JSON) — evita vazar stack/HTML de erro
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err && /CORS/.test(err.message || "")) {
    return res.status(403).json({ error: "Origem não permitida." });
  }
  if (err && err.type === "entity.too.large") {
    return res.status(413).json({ error: "Payload muito grande." });
  }
  if (err && err.name === "MulterError") {
    return res.status(400).json({ error: "Falha no upload do arquivo." });
  }
  logger.error("[Unhandled Route Error]", err);
  res.status(err?.status || 500).json({ error: "Erro interno do servidor." });
});

// Fase 5, Bloco 2, Task 5 (fix round — spec rev.4): backfill idempotente de
// content_rating/tags ausentes (services/parentalBackfill.js) — SEM isso, o
// helper de doc único (utils/parentalFilter.js) LANÇA fail-closed (ruling
// P4) pra qualquer usuário logado não-admin/não-dono ao abrir uma série do
// acervo pré-Bloco-2 (o campo nasceu sem `$set` na Task 1). CONDIÇÃO DURA:
// `app.listen` só roda DEPOIS do backfill terminar — nunca existe uma janela
// onde o servidor está de pé aceitando conexão mas o acervo ainda tem o
// campo ausente. Backfill (ou a própria conexão) falhando → o processo SAI
// (código != 0, PM2 reinicia) em vez de subir e devolver 500 silencioso pra
// metade das rotas — melhor indisponível do que quebrado.
// `require.main === module`: só o boot de verdade (`node server.js` / PM2)
// chega aqui. Testes que fazem `require('../../server')` (são ~28 hoje)
// NUNCA rodam o backfill automaticamente nem o listen — `module.exports = app`
// abaixo continua síncrono e imediato, igual sempre foi; os testes que
// precisam do backfill chamam `backfillCamposParental()` direto (ver
// tests/backend/parentalDocSurfaces.test.js), controlando a ordem sem
// depender deste boot assíncrono.
if (require.main === module) {
  conexaoMongo
    .then(() => require('./services/parentalBackfill').backfillCamposParental())
    .then(() => {
      app.listen(PORT, () => logger.info(`🚀 LORFLUX PROD-READY SERVER | PORT: ${PORT} | ENV: ${process.env.NODE_ENV}`));
    })
    .catch(err => {
      logger.error('[Boot] Nao foi possivel conectar ao Mongo ou rodar o backfill parental — servidor NAO vai subir', err);
      process.exit(1);
    });
}

module.exports = app;
