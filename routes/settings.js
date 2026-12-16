const express = require('express');
const router = express.Router();
const Setting = require('../models/Setting');
const verifyToken = require('../middlewares/verifyToken');
const requireAdmin = require('../middlewares/requireAdmin');
const logger = require('../utils/logger');

// Chaves permitidas na rota pública (sem autenticação)
const PUBLIC_KEYS = [
  'adsense_slot_id', 'adsense_client_id',
  'platform_tagline', 'bunny_cdn_base',
  'premium_price_display', 'premium_cpm_rate',
  'ad_skip_seconds', 'ad_frequency_feed', 'ad_frequency_webtoon',
];

// GET /api/settings/public — configurações públicas (sem auth)
router.get('/public', async (req, res) => {
  try {
    const docs = await Setting.find({ key: { $in: PUBLIC_KEYS } }).lean();
    const result = {};
    docs.forEach(d => { result[d.key] = d.value; });
    // Client ID do Google Sign-In vem do ambiente (não é segredo — vai no HTML
    // de qualquer forma). Presente = frontend mostra o botão "Entrar com Google".
    if (process.env.GOOGLE_CLIENT_ID) result.google_client_id = process.env.GOOGLE_CLIENT_ID;
    res.json(result);
  } catch (err) {
    logger.error('[Settings] GET /public', err);
    res.json({});
  }
});

// GET /api/settings — listar todas (admin)
router.get('/', verifyToken, requireAdmin, async (req, res) => {
  try {
    const settings = await Setting.find().sort({ group: 1, key: 1 }).lean();
    res.json(settings);
  } catch (err) {
    logger.error('[Settings] GET /', err);
    res.status(500).json({ error: 'Erro ao buscar configurações.' });
  }
});

// Fase 7 B3: o ID do AdSense vira atributo de HTML e parte de URL de script;
// só o formato do Google passa. Vazio = AdSense desligado (entra a promoção).
const FORMATO_ADSENSE = {
  adsense_client_id: /^ca-pub-\d{10,20}$/,
  adsense_slot_id: /^\d{5,20}$/,
};

// Fase 7 B3 (revisão de 07/12/2026): a parte dos autores na receita do AdSense é
// uma fração de 0 a 1 ("0.6" = 60%). "60" (percentual) multiplicaria o repasse
// por 60 e "0,6" (vírgula) o service lê como 0: os dois são recusados aqui.
// Vazio volta ao padrão (60%).
const FRACAO_0_A_1 = ['adsense_author_share'];
const fracaoValida = (v) => /^\d+(\.\d+)?$/.test(v) && Number(v) <= 1;

// PUT /api/settings/:key — criar ou atualizar por chave (admin)
router.put('/:key', verifyToken, requireAdmin, async (req, res) => {
  try {
    const { value, label, group } = req.body;
    const formato = FORMATO_ADSENSE[req.params.key];
    if (formato && value && !formato.test(String(value).trim())) {
      return res.status(400).json({ error: req.params.key === 'adsense_slot_id'
        ? 'O ID do bloco do AdSense deve ter só números (ex.: 1234567890).'
        : 'O ID do editor do AdSense deve ter o formato ca-pub-0000000000000000.' });
    }
    if (FRACAO_0_A_1.includes(req.params.key) && value !== undefined && value !== null && String(value).trim() !== '' && !fracaoValida(String(value).trim())) {
      return res.status(400).json({ error: 'A parte dos autores deve ser um número de 0 a 1, com ponto (ex.: 0.6 para 60%).' });
    }
    const setting = await Setting.findOneAndUpdate(
      { key: req.params.key },
      { $set: { value: (formato || FRACAO_0_A_1.includes(req.params.key)) && value ? String(value).trim() : (value ?? ''), label, group } },
      { upsert: true, new: true, runValidators: true }
    );
    logger.info(`[Admin] Configuração atualizada: ${req.params.key} = ${value}`);
    res.json(setting);
  } catch (err) {
    logger.error('[Settings] PUT /:key', err);
    res.status(500).json({ error: 'Erro ao salvar configuração.' });
  }
});

module.exports = router;
