const nodemailer = require('nodemailer');
const logger = require('../utils/logger');

let _transporter = null;
// Injeção exclusiva de testes (mesmo padrão de utils/bunnyStorage.js e
// utils/googleTokenVerifier.js — `__set*ForTests`): as rotas que enviam
// e-mail (forgot-password, recuperação de PIN) não devem falar com um SMTP
// de verdade em teste. Quando setado, `sendEmail` chama isto em vez de
// montar o transporter real.
let testSender = null;

function getTransporter() {
  if (_transporter) return _transporter;

  const { SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS } = process.env;

  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS) {
    throw new Error('Variáveis SMTP_HOST, SMTP_USER e SMTP_PASS são obrigatórias para envio de e-mail.');
  }

  _transporter = nodemailer.createTransport({
    host: SMTP_HOST,
    port: Number(SMTP_PORT) || 465,
    secure: SMTP_SECURE !== 'false', // true por padrão (SSL/TLS na porta 465)
    auth: { user: SMTP_USER, pass: SMTP_PASS }
  });

  return _transporter;
}

// ─── Logo SVG inline (compatível com Apple Mail, Outlook 2019+, Gmail web) ────
const LOGO_HTML = `
  <div style="text-align:center;margin-bottom:32px">
    <img src="data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMTAyNCIgaGVpZ2h0PSIxMDI0IiB2aWV3Qm94PSIwIDAgMTAyNCAxMDI0IiB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjxyZWN0IHdpZHRoPSIxMDI0IiBoZWlnaHQ9IjEwMjQiIGZpbGw9IiMwMDAwMDAiLz48cmVjdCB4PSIxMjgiIHk9IjEyOCIgd2lkdGg9Ijc2OCIgaGVpZ2h0PSI3NjgiIHJ4PSIxODAiIGZpbGw9Im5vbmUiIHN0cm9rZT0iI0ZGRkZGRiIgc3Ryb2tlLXdpZHRoPSIxMiIvPjxwYXRoIGQ9Ik0zNjAgMzAwIEg0NDAgVjYyMCBINzYwIFY3MDAgSDM2MCBaIiBmaWxsPSIjRkZGRkZGIi8+PGcgc3Ryb2tlPSIjMDAwMDAwIiBzdHJva2Utd2lkdGg9IjYiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCI+PGxpbmUgeDE9IjM2MCIgeTE9IjM0MCIgeDI9IjQwMCIgeTI9IjM0MCIvPjxsaW5lIHgxPSIzNjAiIHkxPSI0MjAiIHgyPSI0MDAiIHkyPSI0MjAiLz48bGluZSB4MT0iMzYwIiB5MT0iNTAwIiB4Mj0iNDAwIiB5Mj0iNTAwIi8+PGxpbmUgeDE9IjM2MCIgeTE9IjU4MCIgeDI9IjQwMCIgeTI9IjU4MCIvPjxsaW5lIHgxPSIzNjAiIHkxPSIzODAiIHgyPSIzODUiIHkyPSIzODAiLz48bGluZSB4MT0iMzYwIiB5MT0iNDYwIiB4Mj0iMzg1IiB5Mj0iNDYwIi8+PGxpbmUgeDE9IjM2MCIgeTE9IjU0MCIgeDI9IjM4NSIgeTI9IjU0MCIvPjwvZz48ZyBzdHJva2U9IiMwMDAwMDAiIHN0cm9rZS13aWR0aD0iNiIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIj48bGluZSB4MT0iNDIwIiB5MT0iNzAwIiB4Mj0iNDIwIiB5Mj0iNjYwIi8+PGxpbmUgeDE9IjUyMCIgeTE9IjcwMCIgeDI9IjUyMCIgeTI9IjY2MCIvPjxsaW5lIHgxPSI2MjAiIHkxPSI3MDAiIHgyPSI2MjAiIHkyPSI2NjAiLz48bGluZSB4MT0iNzIwIiB5MT0iNzAwIiB4Mj0iNzIwIiB5Mj0iNjYwIi8+PGxpbmUgeDE9IjQ3MCIgeTE9IjcwMCIgeDI9IjQ3MCIgeTI9IjY3NSIvPjxsaW5lIHgxPSI1NzAiIHkxPSI3MDAiIHgyPSI1NzAiIHkyPSI2NzUiLz48bGluZSB4MT0iNjcwIiB5MT0iNzAwIiB4Mj0iNjcwIiB5Mj0iNjc1Ii8+PC9nPjwvc3ZnPg=="
         alt="Lorflux" width="72" height="72"
         style="border-radius:16px;display:block;margin:0 auto">
    <p style="color:#a1a1aa;font-size:13px;margin-top:12px;margin-bottom:0">Entretenimento digital vertical</p>
  </div>
`;

/**
 * Envia um e-mail transacional.
 * @param {object} options
 * @param {string|string[]} options.to      - Destinatário(s)
 * @param {string}          options.subject - Assunto
 * @param {string}          options.html    - Corpo em HTML
 * @param {string}          [options.text]  - Corpo em texto simples (fallback)
 * @param {object}          [options.headers] - Cabeçalhos extras (Fase 6, T6:
 *        `List-Unsubscribe`/`List-Unsubscribe-Post` do resumo semanal — sem
 *        eles Gmail e Outlook não mostram o botão nativo de descadastro e
 *        tratam o envio em massa como spam).
 * @returns {Promise<object>} Resultado do nodemailer (messageId, etc.)
 */
async function sendEmail({ to, subject, html, text, headers }) {
  if (testSender) return testSender({ to, subject, html, text, headers });

  const from = `"${process.env.FROM_NAME || 'Lorflux'}" <${process.env.FROM_EMAIL || process.env.SMTP_USER}>`;

  try {
    const transporter = getTransporter();
    const info = await transporter.sendMail({ from, to, subject, html, text, headers });
    logger.info(`[Email] Enviado para ${to} — ${subject} (messageId: ${info.messageId})`);
    return info;
  } catch (err) {
    logger.error(`[Email] Falha ao enviar para ${to} — ${subject}:`, err.message);
    throw err;
  }
}

/** Injeção exclusiva de testes (mesmo padrão do googleTokenVerifier). */
function __setSenderForTests(fn) {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('__setSenderForTests só pode ser usado em NODE_ENV=test');
  }
  testSender = fn;
}

// ─── Templates prontos ────────────────────────────────────────────────────────

async function sendWelcome(user) {
  const name = user.nome || user.email;
  return sendEmail({
    to: user.email,
    subject: 'Bem-vindo à Lorflux!',
    html: `
      <div style="font-family:sans-serif;max-width:560px;margin:0 auto;background:#0a0a0b;color:#fff;padding:40px;border-radius:16px">
        ${LOGO_HTML}
        <h2 style="font-size:20px;font-weight:700;margin-bottom:16px">Olá, ${name}!</h2>
        <p style="color:#d4d4d8;line-height:1.6">Sua conta foi criada com sucesso. Explore HQCines, VCines e Hi-Qua na plataforma.</p>
        <a href="${process.env.FRONTEND_URL}" style="display:inline-block;margin-top:24px;padding:12px 28px;background:#e11d48;color:#fff;border-radius:12px;font-weight:700;text-decoration:none">Acessar a plataforma</a>
      </div>
    `
  });
}

async function sendPremiumConfirmation(user) {
  const name = user.nome || user.email;
  const expires = user.premiumExpiresAt ? new Date(user.premiumExpiresAt).toLocaleDateString('pt-BR') : '—';
  return sendEmail({
    to: user.email,
    subject: 'Assinatura Premium ativada — Lorflux',
    html: `
      <div style="font-family:sans-serif;max-width:560px;margin:0 auto;background:#0a0a0b;color:#fff;padding:40px;border-radius:16px">
        ${LOGO_HTML}
        <h2 style="font-size:20px;font-weight:700;margin-bottom:16px">Assinatura Premium ativada!</h2>
        <p style="color:#d4d4d8;line-height:1.6">Olá, ${name}! Seu acesso premium está ativo até <strong>${expires}</strong>. Aproveite todo o conteúdo exclusivo sem anúncios.</p>
        <a href="${process.env.FRONTEND_URL}" style="display:inline-block;margin-top:24px;padding:12px 28px;background:#f59e0b;color:#000;border-radius:12px;font-weight:700;text-decoration:none">Explorar conteúdo premium</a>
      </div>
    `
  });
}

async function sendPasswordReset(user, resetUrl) {
  return sendEmail({
    to: user.email,
    subject: 'Redefinição de senha — Lorflux',
    html: `
      <div style="font-family:sans-serif;max-width:560px;margin:0 auto;background:#0a0a0b;color:#fff;padding:40px;border-radius:16px">
        ${LOGO_HTML}
        <h2 style="font-size:20px;font-weight:700;margin-bottom:16px">Redefinição de senha</h2>
        <p style="color:#d4d4d8;line-height:1.6">Clique no botão abaixo para redefinir sua senha. O link expira em <strong>1 hora</strong>.</p>
        <a href="${resetUrl}" style="display:inline-block;margin-top:24px;padding:12px 28px;background:#e11d48;color:#fff;border-radius:12px;font-weight:700;text-decoration:none">Redefinir senha</a>
        <p style="color:#71717a;font-size:12px;margin-top:24px">Se você não solicitou isso, ignore este e-mail.</p>
      </div>
    `
  });
}

// Fase 5, Bloco 2 (Task 3) — "Recuperação de PIN" (spec rev.3): remove o PIN
// de proteção mediante confirmação por e-mail (a UI oferece definir um novo
// PIN depois). Molde de sendPasswordReset — mesma infra, mesmo TTL de 1h.
async function sendParentalPinReset(user, resetUrl) {
  return sendEmail({
    to: user.email,
    subject: 'Recuperação do PIN de proteção — Lorflux',
    html: `
      <div style="font-family:sans-serif;max-width:560px;margin:0 auto;background:#0a0a0b;color:#fff;padding:40px;border-radius:16px">
        ${LOGO_HTML}
        <h2 style="font-size:20px;font-weight:700;margin-bottom:16px">Recuperação do PIN de proteção</h2>
        <p style="color:#d4d4d8;line-height:1.6">Clique no botão abaixo para remover o PIN de proteção da sua conta. Você poderá definir um novo PIN em seguida. O link expira em <strong>1 hora</strong>.</p>
        <a href="${resetUrl}" style="display:inline-block;margin-top:24px;padding:12px 28px;background:#e11d48;color:#fff;border-radius:12px;font-weight:700;text-decoration:none">Remover PIN</a>
        <p style="color:#71717a;font-size:12px;margin-top:24px">Se você não solicitou isso, ignore este e-mail.</p>
      </div>
    `
  });
}

// ─── Resumo semanal de novidades (Fase 6, T6) ─────────────────────────────────
// Único e-mail NÃO transacional do projeto: só sai para `consent.marketing`,
// e o que entra nele já vem recortado pela classificação da conta
// (services/novidadesService.js). Aqui é só a apresentação.

/**
 * Aviso de serviço (Fase 7, frente C): a obra de um Bilhete de Cinema sai do
 * catálogo em até 15 dias (fim da licença). Vai a quem comprou o bilhete; não
 * é marketing, então não depende do consentimento de novidades.
 */
async function sendAvisoSaidaDeObra(user, { titulo, saidaEm }) {
  const nome = escaparHtml(user.nome || user.email);
  const obra = escaparHtml(titulo);
  const data = new Date(saidaEm).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  return sendEmail({
    to: user.email,
    subject: `${titulo} sai do catálogo da Lorflux em ${data}`,
    html: `
      <div style="font-family:sans-serif;max-width:560px;margin:0 auto;background:#0a0a0b;color:#fff;padding:40px;border-radius:16px">
        ${LOGO_HTML}
        <h2 style="font-size:20px;font-weight:700;margin-bottom:8px">Olá, ${nome}!</h2>
        <p style="color:#d4d4d8;line-height:1.6;margin-top:0">A obra <strong>${obra}</strong>, que você tem pelo Bilhete de Cinema, sai do catálogo da Lorflux em <strong>${data}</strong>, por fim de licença. O bilhete vale enquanto a obra estiver no catálogo, então aproveite até lá.</p>
        <a href="${process.env.FRONTEND_URL || ''}" style="display:inline-block;margin-top:24px;padding:12px 28px;background:#e11d48;color:#fff;border-radius:12px;font-weight:700;text-decoration:none">Abrir a Lorflux</a>
      </div>
    `
  });
}

/** Escapa texto vindo do banco — título de obra e de capítulo entram no HTML. */
function escaparHtml(valor) {
  return String(valor == null ? '' : valor)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const ROTULO_CAPITULO = { hiqua: 'Capítulo' };

function linhaDaObra(grupo) {
  const { serie, episodios } = grupo;
  const rotulo = ROTULO_CAPITULO[serie.content_type] || 'Episódio';
  const numeros = episodios.map((e) => e.episode_number).join(', ');
  const titulo = escaparHtml(serie.title);
  // Deep link do app/site: o mesmo formato que o push de capítulo novo usa
  // (services/notificationService.js, montarPayload) — abre a obra direto.
  const url = `${process.env.FRONTEND_URL || ''}/?abrir=${serie._id}&tipo=${serie.content_type}`;
  const capa = serie.cover_image
    ? `<img src="${escaparHtml(serie.cover_image)}" alt="" width="64" height="96" style="display:block;border-radius:8px;object-fit:cover">`
    : '';

  return `
    <tr>
      <td style="padding:12px 0;vertical-align:top;width:64px">${capa}</td>
      <td style="padding:12px 0 12px 16px;vertical-align:top">
        <a href="${url}" style="color:#fff;font-size:16px;font-weight:700;text-decoration:none">${titulo}</a>
        <p style="color:#a1a1aa;font-size:13px;margin:6px 0 0">${episodios.length === 1 ? rotulo : rotulo + 's'} ${numeros}</p>
      </td>
    </tr>
  `;
}

/**
 * @param {object} user                 - precisa de email e nome
 * @param {object} opts
 * @param {Array}  opts.grupos          - [{ serie, episodios }] já filtrados
 * @param {string} opts.urlDescadastro  - link de um clique, sem login
 */
async function sendResumoSemanal(user, { grupos, urlDescadastro }) {
  const nome = user.nome || user.email;
  const capitulos = grupos.reduce((total, g) => total + g.episodios.length, 0);
  const assunto = capitulos === 1
    ? 'Tem capítulo novo na Lorflux'
    : `${capitulos} capítulos novos na Lorflux`;

  return sendEmail({
    to: user.email,
    subject: assunto,
    // RFC 8058: com `List-Unsubscribe-Post`, o cliente de e-mail descadastra
    // em um clique, sem nem abrir o navegador — por isso a rota aceita POST.
    headers: {
      'List-Unsubscribe': `<${urlDescadastro}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
    html: `
      <div style="font-family:sans-serif;max-width:560px;margin:0 auto;background:#0a0a0b;color:#fff;padding:40px;border-radius:16px">
        ${LOGO_HTML}
        <h2 style="font-size:20px;font-weight:700;margin-bottom:8px">Olá, ${escaparHtml(nome)}!</h2>
        <p style="color:#d4d4d8;line-height:1.6;margin-top:0">O que entrou no ar nesta semana:</p>
        <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;margin-top:16px">
          ${grupos.map(linhaDaObra).join('')}
        </table>
        <a href="${process.env.FRONTEND_URL || ''}" style="display:inline-block;margin-top:28px;padding:12px 28px;background:#e11d48;color:#fff;border-radius:12px;font-weight:700;text-decoration:none">Abrir a Lorflux</a>
        <p style="color:#71717a;font-size:12px;margin-top:32px;line-height:1.6">
          Você recebe este resumo porque autorizou nas preferências da sua conta.
          <a href="${urlDescadastro}" style="color:#a1a1aa">Não quero mais receber</a>.
        </p>
      </div>
    `,
    text:
      `Olá, ${nome}!\n\nO que entrou no ar nesta semana:\n\n` +
      grupos.map((g) => `- ${g.serie.title}: ${g.episodios.map((e) => e.episode_number).join(', ')}`).join('\n') +
      `\n\nAbra a Lorflux: ${process.env.FRONTEND_URL || ''}\n\n` +
      `Para não receber mais este resumo: ${urlDescadastro}\n`,
  });
}

module.exports = { sendEmail, sendAvisoSaidaDeObra, sendWelcome, sendPremiumConfirmation, sendPasswordReset, sendParentalPinReset, sendResumoSemanal, __setSenderForTests };
