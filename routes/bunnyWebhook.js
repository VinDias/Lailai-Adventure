const express = require('express');
const router = express.Router();
const logger = require('../utils/logger');
const Episode = require('../models/Episode');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const axios = require('axios');
const { podeVerRascunho, isAdminUser, temCanalAtivo, serieDeCanalAtivoDoUsuario } = require('../utils/ownership');
const { serieVisivelPara } = require('../utils/parentalFilter');
const { autorizarConteudo, responderBloqueio } = require('../utils/autorizacaoConteudo');
const { urlAssinada } = require('../utils/assinaturaCdnBunny');

const { toSlug } = require('../utils/slug');

/**
 * Resolve o slug de destino de upload-image/upload-image-batch (Fase 5
 * Bloco 1, Task 5 — "Uploads: auth"). Admin: contrato ANTIGO intacto —
 * seriesSlug texto-livre do body, slugificado aqui exatamente como sempre
 * foi (byte a byte, inclusive quando vazio → sem pasta de série). Dono de
 * canal (não-admin): exige seriesId REAL no body — o servidor resolve
 * série→canal→ownerId (utils/ownership.js) e deriva o slug do TÍTULO da
 * série resolvida com a MESMA toSlug que o admin usa — o arquivo do
 * ilustrador cai exatamente onde cairia se o admin subisse pra mesma série.
 * Um eventual seriesSlug enviado por um não-admin é IGNORADO — o dono nunca
 * escolhe o caminho. Chamar só depois de confirmar (fora daqui) que o
 * usuário é admin OU dono de algum canal ativo.
 * Retorna { slug } em sucesso, ou { status, error } prontos para
 * res.status(status).json({ error }).
 */
async function resolveUploadSlug(req, isAdmin) {
  if (isAdmin) {
    return { slug: toSlug(req.body?.seriesSlug) };
  }
  const seriesId = req.body?.seriesId;
  if (!seriesId) {
    return { status: 400, error: 'seriesId é obrigatório.' };
  }
  const series = await serieDeCanalAtivoDoUsuario(req.user.id, seriesId);
  if (!series) {
    return { status: 404, error: 'Série não encontrada.' };
  }
  return { slug: toSlug(series.title) };
}

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
    allowed.includes(file.mimetype) ? cb(null, true) : cb(new Error('Apenas imagens são permitidas.'));
  }
});

const videoUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      const tmpDir = path.join(__dirname, '../uploads/tmp');
      if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
      cb(null, tmpDir);
    },
    filename: (req, file, cb) => {
      cb(null, `bunny-${Date.now()}${path.extname(file.originalname)}`);
    }
  }),
  limits: { fileSize: 800 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = ['video/mp4', 'video/quicktime', 'video/x-matroska', 'video/mkv', 'video/matroska'];
    allowed.includes(file.mimetype) ? cb(null, true) : cb(new Error('Apenas MP4, MOV e MKV são permitidos.'));
  }
});

// O Bunny Stream tem DUAS numerações de estado (documentação oficial, conferida em 13/12/2026):
// - a do OBJETO do vídeo, que vem na consulta (GET .../videos/{id}, campo `status`, VideoModelStatus,
//   https://bunny.net/docs/reference/video_getvideo): 0 Created, 1 Uploaded, 2 Processing,
//   3 Transcoding, 4 Finished, 5 Error, 6 UploadFailed, 7 JitSegmenting, 8 JitPlaylistsCreated;
// - a do AVISO (webhook, campo `Status`, https://bunny.net/docs/stream-webhook): 0 Queued,
//   1 Processing, 2 Encoding, 3 Finished, 4 Resolution finished (UMA resolução pronta, um aviso por
//   resolução, antes do 3), 5 Failed, 6 PresignedUploadStarted, 7 PresignedUploadFinished,
//   8 PresignedUploadFailed, 9 a 13 legendas, título, capítulos e momentos gerados, 32 VideoDeleted,
//   33 SmartGenerationFailed. Os avisos podem chegar fora de ordem e repetidos.
// Até 13/12/2026 o aviso era lido com a numeração do objeto: o 4 de uma resolução publicava o
// episódio e o 3 (Finished), que chega depois, o devolvia para "processing" (REGRESSOES.md).

// Estado do episódio do admin pelo estado do OBJETO do vídeo (consulta manual em /video-status).
const BUNNY_STATUS_MAP = {
  0: 'draft',
  1: 'processing',
  2: 'processing',
  3: 'processing',
  4: 'published',
  5: 'draft',
  6: 'draft'
};

// O aviso traduzido para o estado equivalente do OBJETO, a única numeração que o resto do código
// lê. O que não está aqui não muda estado nenhum: 4 (uma resolução pronta; o vídeo só está
// completo no 3), legendas, capítulos e momentos gerados, vídeo apagado, falha de geração.
const OBJETO_PELO_AVISO = { 0: 1, 1: 2, 2: 3, 3: 4, 5: 5, 6: 0, 7: 1, 8: 6 };

function objetoPeloAviso(statusDoAviso) {
  // Só número inteiro (ou texto só com dígitos): null, '' e false não viram 0 (Queued).
  const n = typeof statusDoAviso === 'string' && /^\d+$/.test(statusDoAviso.trim()) ? Number(statusDoAviso) : statusDoAviso;
  return Number.isInteger(n) && Object.prototype.hasOwnProperty.call(OBJETO_PELO_AVISO, n) ? OBJETO_PELO_AVISO[n] : null;
}

// Estado de agora do vídeo no Bunny, na régua do episódio (null: sem resposta,
// ou estado que não está na tabela, como o JIT, que toca).
async function estadoDoVideoNoBunny(videoGuid) {
  const bunnyStream = require('../utils/bunnyStream');
  try {
    if (!bunnyStream.isConfigured()) return null;
    const video = await bunnyStream.getVideo(String(videoGuid));
    return (video && BUNNY_STATUS_MAP[video.status]) || null;
  } catch (e) {
    logger.error(`[Bunny Webhook] Consulta ao Bunny do vídeo ${videoGuid} falhou`, e);
    return null;
  }
}

const verifyBunnyWebhook = require('../middlewares/verifyBunnyWebhook');

router.post('/webhook', express.json(), verifyBunnyWebhook, async (req, res) => {
  const { VideoGuid, Status, VideoLibraryId } = req.body;

  logger.info(`[Bunny Webhook] Video ${VideoGuid} status: ${Status}`);

  if (!VideoGuid || Status === undefined) {
    return res.status(400).json({ error: 'Payload inválido.' });
  }

  try {
    // Fase 8, item 2: vídeo enviado no cadastro de ANÚNCIO. Ramo próprio, que
    // nunca mexe em episódio: o aviso só faz o servidor conferir o vídeo no
    // Bunny (duração, proporção, conversão) e responder.
    const doAnuncio = await require('../services/anuncioVideoService').aplicarAvisoDoBunny(VideoGuid);
    if (doAnuncio) {
      logger.info(`[Bunny Webhook] Vídeo de anúncio ${VideoGuid}: ${doAnuncio.estado}`);
      return res.json({ received: true });
    }

    // O aviso na numeração do objeto (null: aviso que não muda estado).
    const objeto = objetoPeloAviso(Status);

    // Frente A, item 9 (risco R9): vídeo enviado pelo AUTOR no portal. O
    // estado do Bunny só atualiza o estado do vídeo; o episódio NÃO muda de
    // status, não é publicado e nenhum aviso de capítulo novo sai. Quem
    // publica episódio de autor é a aprovação na fila. O vídeo do admin
    // segue o caminho de sempre, logo abaixo.
    const doAutor = await require('../services/videoAutorService').aplicarAvisoDoBunny(VideoGuid, objeto);
    if (doAutor) {
      if (Number(Status) === 32 && doAutor.status === 'published') {
        logger.error(`[Bunny Webhook] O vídeo ${VideoGuid} de um episódio de autor PUBLICADO foi apagado no Bunny. Conferir o episódio.`);
      }
      logger.info(`[Bunny Webhook] Vídeo de autor ${VideoGuid}: ${doAutor.videoEnvio?.estado} (episódio "${doAutor.title}" segue ${doAutor.status})`);
      return res.json({ received: true });
    }

    if (objeto === null) {
      // 32 = vídeo apagado no Bunny: episódio publicado com ele não toca mais.
      if (Number(Status) === 32 && await Episode.exists({ bunnyVideoId: VideoGuid, status: 'published' })) {
        logger.error(`[Bunny Webhook] O vídeo ${VideoGuid} de um episódio PUBLICADO foi apagado no Bunny. Conferir o episódio.`);
      } else {
        logger.info(`[Bunny Webhook] Aviso ${Status} do vídeo ${VideoGuid}: não muda o estado do episódio.`);
      }
      return res.json({ received: true });
    }

    let mongoStatus = BUNNY_STATUS_MAP[objeto];
    const cdnHostname = process.env.BUNNY_CDN_HOSTNAME;

    // Publicado SEM video_url (o admin criou já publicado e colou o id do
    // vídeo; o player toca pelo bunnyVideoId): o aviso que o tiraria do ar é
    // conferido com o Bunny antes, como no vídeo do autor. Vale o estado de
    // agora do vídeo. Vídeo pronto, ou Bunny sem resposta: fica no ar.
    if (mongoStatus !== 'published'
      && await Episode.exists({ bunnyVideoId: VideoGuid, status: 'published', video_url: { $in: [null, ''] } })) {
      const agora = await estadoDoVideoNoBunny(VideoGuid);
      if (!agora || agora === 'published') {
        logger.warn(`[Bunny Webhook] Episódio PUBLICADO com o vídeo ${VideoGuid} recebeu o aviso ${Status}; o Bunny não confirmou a mudança: segue publicado.`);
        return res.json({ received: true });
      }
      mongoStatus = agora;
    }

    const updateData = { status: mongoStatus };

    if (mongoStatus === 'published' && cdnHostname) {
      // Monta a URL HLS padrão do Bunny Stream
      updateData.video_url = `https://${cdnHostname}/${VideoGuid}/playlist.m3u8`;
    }

    // Episódio publicado E com vídeo (video_url) não sai do ar por aviso do
    // Bunny: aviso repetido ou fora de ordem, reprocessamento pedido no
    // painel. Fica no ar e o caso vai para o log (a mesma regra do vídeo de
    // autor). Publicado SEM video_url só chega aqui com o Bunny confirmando
    // que o vídeo não está pronto (logo acima): segue o aviso até o 3.
    const filtro = mongoStatus === 'published'
      ? { bunnyVideoId: VideoGuid }
      : { bunnyVideoId: VideoGuid, $or: [{ status: { $ne: 'published' } }, { video_url: { $in: [null, ''] } }] };
    const episode = await Episode.findOneAndUpdate(filtro, { $set: updateData }, { new: true });

    if (episode) {
      logger.info(`[Bunny Webhook] Episódio "${episode.title}" atualizado para status: ${mongoStatus}`);

      // Bunny terminou a conversão (aviso 3, Finished) e o episódio ficou
      // publicado → dispara o push de capítulo novo. Fire-and-forget: o
      // webhook nunca espera o envio terminar.
      if (mongoStatus === 'published') {
        require('../services/notificationService')
          .notifyEpisodePublished(episode._id)
          .catch(err => logger.error('[Push] Falha no envio de capitulo novo', err));

        // 5º dos 6 pontos de disparo do push (Task 5, ledger).
        require('../services/recommendationService').dispararRecalculo(episode.seriesId, 'capitulo_publicado');
      }
    } else if (await Episode.exists({ bunnyVideoId: VideoGuid, status: 'published' })) {
      logger.error(`[Bunny Webhook] Episódio PUBLICADO com o vídeo ${VideoGuid} recebeu o aviso ${Status}: segue publicado. Conferir o vídeo no ar.`);
    } else {
      logger.warn(`[Bunny Webhook] Nenhum episódio encontrado com bunnyVideoId: ${VideoGuid}`);
    }
  } catch (err) {
    logger.error('[Bunny Webhook Error]', err);
  }

  res.json({ received: true });
});

// Endpoint para iniciar upload de vídeo via Bunny API
router.post('/upload', async (req, res) => {
  const verifyToken = require('../middlewares/verifyToken');
  const requireAdmin = require('../middlewares/requireAdmin');

  verifyToken(req, res, async () => {
    requireAdmin(req, res, async () => {
      try {
        const { title, episodeId } = req.body;
        if (!title || !episodeId) {
          return res.status(400).json({ error: 'title e episodeId são obrigatórios.' });
        }

        const apiKey = process.env.BUNNY_API_KEY;
        const libraryId = process.env.BUNNY_LIBRARY_ID;

        if (!apiKey || !libraryId) {
          return res.status(500).json({ error: 'Credenciais Bunny.net não configuradas.' });
        }

        // Cria o vídeo na biblioteca do Bunny Stream
        const response = await fetch(`https://video.bunnycdn.com/library/${libraryId}/videos`, {
          method: 'POST',
          headers: {
            'AccessKey': apiKey,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ title })
        });

        if (!response.ok) {
          const errText = await response.text();
          logger.error('[Bunny Upload Error]', errText);
          return res.status(502).json({ error: 'Erro ao criar vídeo no Bunny Stream.' });
        }

        const bunnyVideo = await response.json();
        const { guid: bunnyVideoId } = bunnyVideo;

        // Salva o bunnyVideoId no episódio
        await Episode.findByIdAndUpdate(episodeId, {
          bunnyVideoId,
          status: 'processing'
        });

        // Retorna a URL de upload TUS (protocolo usado pelo Bunny)
        const uploadUrl = `https://video.bunnycdn.com/tusupload`;

        logger.info(`[Bunny] Vídeo criado: ${bunnyVideoId} para episódio ${episodeId}`);

        res.json({
          success: true,
          bunnyVideoId,
          uploadUrl,
          libraryId,
          headers: {
            AuthorizationSignature: '',
            AuthorizationExpire: '',
            VideoId: bunnyVideoId,
            LibraryId: libraryId
          }
        });
      } catch (err) {
        logger.error('[Bunny Upload Init Error]', err);
        res.status(500).json({ error: 'Erro interno.' });
      }
    });
  });
});

// POST /api/bunny/upload-image — upload de imagem para Bunny Storage.
// Fase 5 Bloco 1, Task 5: admin OU dono do canal da serie alvo (ver
// resolveUploadSlug acima) — nao e mais admin-only puro.
router.post('/upload-image', (req, res) => {
  const verifyToken = require('../middlewares/verifyToken');

  verifyToken(req, res, async () => {
    // Gate e resolução aguardam o Mongo — sem try/catch, uma falha de infra
    // aqui viraria unhandled rejection (derruba o processo), não 500.
    let isAdmin;
    try {
      isAdmin = isAdminUser(req.user);
      if (!isAdmin && !(await temCanalAtivo(req.user.id))) {
        return res.status(403).json({ error: 'Voce nao e dono de nenhum canal ativo.' });
      }
    } catch (err) {
      logger.error('[Bunny Storage] gate de upload-image', err);
      return res.status(500).json({ error: 'Erro interno ao validar o upload.' });
    }

    imageUpload.single('image')(req, res, async (err) => {
      if (err) return res.status(400).json({ error: err.message });
      if (!req.file) return res.status(400).json({ error: 'Nenhum arquivo enviado.' });

      let target;
      try {
        target = await resolveUploadSlug(req, isAdmin);
      } catch (resolveErr) {
        logger.error('[Bunny Storage] resolveUploadSlug em upload-image', resolveErr);
        return res.status(500).json({ error: 'Erro interno ao validar o upload.' });
      }
      if (target.status) return res.status(target.status).json({ error: target.error });

      const storageZone = process.env.BUNNY_STORAGE_ZONE;
      const storageKey = process.env.BUNNY_STORAGE_KEY;

      if (!storageZone || !storageKey) {
        return res.status(500).json({ error: 'BUNNY_STORAGE_ZONE e BUNNY_STORAGE_KEY não configurados no .env.' });
      }

      try {
        const ext = (req.file.originalname.split('.').pop() || 'jpg').toLowerCase();
        const filename = `${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
        const slug = target.slug;
        const remotePath = slug ? `lorflux/series/${slug}/covers/${filename}` : `lorflux/${filename}`;

        const uploadRes = await fetch(`https://${process.env.BUNNY_STORAGE_ENDPOINT || 'storage.bunnycdn.com'}/${storageZone}/${remotePath}`, {
          method: 'PUT',
          headers: { 'AccessKey': storageKey, 'Content-Type': 'application/octet-stream' },
          body: req.file.buffer
        });

        if (!uploadRes.ok) {
          const errText = await uploadRes.text();
          logger.error('[Bunny Storage] Erro no upload:', errText);
          return res.status(502).json({ error: 'Erro ao enviar imagem para Bunny Storage.' });
        }

        const cdnHostname = process.env.BUNNY_STORAGE_HOSTNAME || `${storageZone}.b-cdn.net`;
        const url = `https://${cdnHostname}/${remotePath}`;
        logger.info(`[Bunny Storage] Imagem enviada: ${url}`);
        res.json({ url });
      } catch (err) {
        logger.error('[Bunny Storage Upload Error]', err);
        res.status(500).json({ error: 'Erro interno ao fazer upload.' });
      }
    });
  });
});

// POST /api/bunny/upload-image-batch — upload em lote de imagens para Bunny Storage (até 138 painéis)
// Fase 5 Bloco 1, Task 5: mesma guarda de upload-image (admin OU dono do
// canal da serie alvo).
router.post('/upload-image-batch', (req, res) => {
  const verifyToken = require('../middlewares/verifyToken');

  verifyToken(req, res, async () => {
    // Mesmo motivo do upload-image: await de Mongo fora de try/catch viraria
    // unhandled rejection em falha de infra.
    let isAdmin;
    try {
      isAdmin = isAdminUser(req.user);
      if (!isAdmin && !(await temCanalAtivo(req.user.id))) {
        return res.status(403).json({ error: 'Voce nao e dono de nenhum canal ativo.' });
      }
    } catch (err) {
      logger.error('[Bunny Storage] gate de upload-image-batch', err);
      return res.status(500).json({ error: 'Erro interno ao validar o upload.' });
    }

    const batchUpload = multer({
      storage: multer.memoryStorage(),
      limits: { fileSize: 50 * 1024 * 1024, files: 138 },
      fileFilter: (req, file, cb) => {
        const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
        allowed.includes(file.mimetype) ? cb(null, true) : cb(new Error(`Arquivo "${file.originalname}" não é uma imagem válida.`));
      }
    });

    batchUpload.array('images', 138)(req, res, async (err) => {
      if (err) return res.status(400).json({ error: err.message });
      if (!req.files || req.files.length === 0) return res.status(400).json({ error: 'Nenhum arquivo enviado.' });

      let target;
      try {
        target = await resolveUploadSlug(req, isAdmin);
      } catch (resolveErr) {
        logger.error('[Bunny Storage] resolveUploadSlug em upload-image-batch', resolveErr);
        return res.status(500).json({ error: 'Erro interno ao validar o upload.' });
      }
      if (target.status) return res.status(target.status).json({ error: target.error });

      const storageZone = process.env.BUNNY_STORAGE_ZONE;
      const storageKey = process.env.BUNNY_STORAGE_KEY;

      if (!storageZone || !storageKey) {
        return res.status(500).json({ error: 'BUNNY_STORAGE_ZONE e BUNNY_STORAGE_KEY não configurados no .env.' });
      }

      const cdnHostname = process.env.BUNNY_STORAGE_HOSTNAME || `${storageZone}.b-cdn.net`;

      const uploadOne = async (file, index) => {
        try {
          const ext = (file.originalname.split('.').pop() || 'jpg').toLowerCase();
          const filename = `${Date.now()}-${index}-${Math.random().toString(36).slice(2)}.${ext}`;
          const slug = target.slug;
          const remotePath = slug ? `lorflux/series/${slug}/panels/${filename}` : `lorflux/panels/${filename}`;

          const uploadRes = await fetch(`https://${process.env.BUNNY_STORAGE_ENDPOINT || 'storage.bunnycdn.com'}/${storageZone}/${remotePath}`, {
            method: 'PUT',
            headers: { 'AccessKey': storageKey, 'Content-Type': 'application/octet-stream' },
            body: file.buffer
          });

          if (!uploadRes.ok) {
            const errText = await uploadRes.text();
            logger.error(`[Bunny Batch] Falha no arquivo "${file.originalname}":`, errText);
            return { success: false, filename: file.originalname, index, error: 'Erro no Bunny Storage.' };
          }

          const url = `https://${cdnHostname}/${remotePath}`;
          return { success: true, filename: file.originalname, index, url };
        } catch (e) {
          logger.error(`[Bunny Batch] Exceção no arquivo "${file.originalname}":`, e);
          return { success: false, filename: file.originalname, index, error: e.message };
        }
      };

      const settled = await Promise.allSettled(req.files.map((f, i) => uploadOne(f, i)));
      const results = settled.map(r => r.status === 'fulfilled' ? r.value : { success: false, error: r.reason?.message });

      const successCount = results.filter(r => r.success).length;
      const failCount = results.length - successCount;

      logger.info(`[Bunny Batch] Lote concluído: ${successCount} ok, ${failCount} falhas de ${results.length} arquivos`);
      res.json({ results, successCount, failCount, total: results.length });
    });
  });
});

// POST /api/bunny/upload-audio — upload de arquivo de áudio para Bunny Storage
router.post('/upload-audio', (req, res) => {
  const verifyToken = require('../middlewares/verifyToken');
  const requireAdmin = require('../middlewares/requireAdmin');

  verifyToken(req, res, () => {
    requireAdmin(req, res, () => {
      const audioUpload = multer({
        storage: multer.memoryStorage(),
        limits: { fileSize: 200 * 1024 * 1024 },
        fileFilter: (req, file, cb) => {
          const allowed = ['audio/mpeg', 'audio/mp3', 'audio/aac', 'audio/mp4', 'audio/x-m4a', 'audio/ogg', 'audio/wav'];
          allowed.includes(file.mimetype) ? cb(null, true) : cb(new Error('Apenas MP3, AAC, M4A, OGG e WAV são permitidos.'));
        }
      });

      audioUpload.single('audio')(req, res, async (err) => {
        if (err) return res.status(400).json({ error: err.message });
        if (!req.file) return res.status(400).json({ error: 'Nenhum arquivo enviado.' });

        const storageZone = process.env.BUNNY_STORAGE_ZONE;
        const storageKey = process.env.BUNNY_STORAGE_KEY;

        if (!storageZone || !storageKey) {
          return res.status(500).json({ error: 'BUNNY_STORAGE_ZONE e BUNNY_STORAGE_KEY não configurados no .env.' });
        }

        try {
          const ext = (req.file.originalname.split('.').pop() || 'mp3').toLowerCase();
          const filename = `${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
          const slug = toSlug(req.body?.seriesSlug);
          const remotePath = slug ? `lorflux/series/${slug}/audio/${filename}` : `lorflux/audio/${filename}`;

          const uploadRes = await fetch(`https://${process.env.BUNNY_STORAGE_ENDPOINT || 'storage.bunnycdn.com'}/${storageZone}/${remotePath}`, {
            method: 'PUT',
            headers: { 'AccessKey': storageKey, 'Content-Type': 'application/octet-stream' },
            body: req.file.buffer
          });

          if (!uploadRes.ok) {
            const errText = await uploadRes.text();
            logger.error('[Bunny Audio] Erro no upload:', errText);
            return res.status(502).json({ error: 'Erro ao enviar áudio para Bunny Storage.' });
          }

          const cdnHostname = process.env.BUNNY_STORAGE_HOSTNAME || `${storageZone}.b-cdn.net`;
          const url = `https://${cdnHostname}/${remotePath}`;
          logger.info(`[Bunny Audio] Arquivo enviado: ${url}`);
          res.json({ url });
        } catch (err) {
          logger.error('[Bunny Audio Upload Error]', err);
          res.status(500).json({ error: 'Erro interno ao fazer upload de áudio.' });
        }
      });
    });
  });
});

// POST /api/bunny/upload-video — upload de vídeo para Bunny Stream
router.post('/upload-video', (req, res) => {
  const verifyToken = require('../middlewares/verifyToken');
  const requireAdmin = require('../middlewares/requireAdmin');

  verifyToken(req, res, () => {
    requireAdmin(req, res, () => {
      videoUpload.single('video')(req, res, async (err) => {
        if (err) return res.status(400).json({ error: err.message });
        if (!req.file) return res.status(400).json({ error: 'Nenhum arquivo enviado.' });

        const apiKey = process.env.BUNNY_API_KEY;
        const libraryId = process.env.BUNNY_LIBRARY_ID;
        const cdnHostname = process.env.BUNNY_CDN_HOSTNAME;

        if (!apiKey || !libraryId) {
          fs.unlink(req.file.path, () => {});
          return res.status(500).json({ error: 'BUNNY_API_KEY e BUNNY_LIBRARY_ID não configurados no .env.' });
        }

        const { episodeId, title } = req.body;
        if (!episodeId || !title) {
          fs.unlink(req.file.path, () => {});
          return res.status(400).json({ error: 'episodeId e title são obrigatórios.' });
        }

        try {
          // 1. Cria o vídeo na biblioteca Bunny Stream
          const createRes = await fetch(`https://video.bunnycdn.com/library/${libraryId}/videos`, {
            method: 'POST',
            headers: { 'AccessKey': apiKey, 'Content-Type': 'application/json' },
            body: JSON.stringify({ title })
          });

          if (!createRes.ok) throw new Error('Erro ao criar vídeo no Bunny Stream.');
          const { guid: bunnyVideoId } = await createRes.json();

          // 2. Faz upload do arquivo para o Bunny Stream via axios (streaming do disco)
          const fileStream = fs.createReadStream(req.file.path);
          const stat = fs.statSync(req.file.path);

          await axios.put(
            `https://video.bunnycdn.com/library/${libraryId}/videos/${bunnyVideoId}`,
            fileStream,
            {
              headers: {
                'AccessKey': apiKey,
                'Content-Type': 'application/octet-stream',
                'Content-Length': stat.size
              },
              maxContentLength: Infinity,
              maxBodyLength: Infinity
            }
          );

          fs.unlink(req.file.path, () => {});

          // 3. Atualiza o episódio no banco
          await Episode.findByIdAndUpdate(episodeId, { bunnyVideoId, status: 'processing' });

          const videoUrl = cdnHostname ? `https://${cdnHostname}/${bunnyVideoId}/playlist.m3u8` : null;
          logger.info(`[Bunny Stream] Vídeo enviado: ${bunnyVideoId} para episódio ${episodeId}`);
          res.json({ success: true, bunnyVideoId, videoUrl });
        } catch (err) {
          fs.unlink(req.file.path, () => {});
          logger.error('[Bunny Video Upload Error]', err);
          res.status(500).json({ error: 'Erro ao enviar vídeo.' });
        }
      });
    });
  });
});

// GET /api/bunny/video-status/:videoId — consulta status real no Bunny e atualiza o episódio
router.get('/video-status/:videoId', (req, res) => {
  const verifyToken = require('../middlewares/verifyToken');
  const requireAdmin = require('../middlewares/requireAdmin');
  verifyToken(req, res, () => {
    requireAdmin(req, res, async () => {
      const { videoId } = req.params;
      const apiKey = process.env.BUNNY_API_KEY;
      const libraryId = process.env.BUNNY_LIBRARY_ID;
      const cdnHostname = process.env.BUNNY_CDN_HOSTNAME;

      if (!apiKey || !libraryId) {
        return res.status(500).json({ error: 'BUNNY_API_KEY / BUNNY_LIBRARY_ID não configurados.' });
      }

      try {
        const bunnyRes = await fetch(`https://video.bunnycdn.com/library/${libraryId}/videos/${videoId}`, {
          headers: { 'AccessKey': apiKey }
        });
        if (!bunnyRes.ok) return res.status(502).json({ error: 'Erro ao consultar Bunny.' });

        const video = await bunnyRes.json();

        // Fase 8, item 2: vídeo de anúncio também não mexe em episódio aqui.
        const doAnuncio = await require('../services/anuncioVideoService').aplicarAvisoDoBunny(videoId);
        if (doAnuncio) {
          return res.json({ bunnyStatus: video.status, anuncio: require('../services/anuncioVideoService').resumo(doAnuncio), videoDeAnuncio: true });
        }

        // Frente A, item 9 (risco R9): a consulta manual também não publica
        // episódio cujo vídeo foi enviado pelo autor; só atualiza o estado do
        // vídeo. A publicação dele é pela fila de aprovação.
        const doAutor = await require('../services/videoAutorService').aplicarStatusDoBunny(videoId, video.status);
        if (doAutor) {
          logger.info(`[Bunny Status] ${videoId} (vídeo de autor) → Bunny:${video.status} vídeo:${doAutor.videoEnvio?.estado}`);
          return res.json({ bunnyStatus: video.status, mongoStatus: doAutor.status, episode: doAutor, videoDoAutor: true });
        }

        const mongoStatus = BUNNY_STATUS_MAP[video.status] ?? 'draft';

        const updateData = { status: mongoStatus };
        if (video.status === 4 && cdnHostname) {
          updateData.video_url = `https://${cdnHostname}/${videoId}/playlist.m3u8`;
        }

        const episode = await Episode.findOneAndUpdate(
          { bunnyVideoId: videoId },
          { $set: updateData },
          { new: true }
        );

        logger.info(`[Bunny Status] ${videoId} → Bunny:${video.status} DB:${mongoStatus}`);

        // 6º caminho de disparo: sincronização manual (admin consulta o Bunny
        // direto quando o webhook automático se perde) também pode publicar
        // o episódio. Fire-and-forget, igual aos demais — claim + guarda de
        // conteúdo em notifyEpisodePublished tornam seguro repetir a sync.
        if (episode && mongoStatus === 'published') {
          require('../services/notificationService')
            .notifyEpisodePublished(episode._id)
            .catch(err => logger.error('[Push] Falha no envio de capitulo novo', err));

          // 6º dos 6 pontos de disparo do push (Task 5, ledger).
          require('../services/recommendationService').dispararRecalculo(episode.seriesId, 'capitulo_publicado');
        }

        res.json({ bunnyStatus: video.status, mongoStatus, episode });
      } catch (err) {
        logger.error('[Bunny Status Check]', err);
        res.status(500).json({ error: 'Erro ao verificar status.' });
      }
    });
  });
});

// GET /api/bunny/signed-url?videoId=xxx — gera URL assinada para playback seguro.
// optionalAuth: qualquer usuário pode assinar — free vê anúncio antes (gate no cliente).
router.get('/signed-url', (req, res) => {
  const optionalAuth = require('../middlewares/optionalAuth');
  optionalAuth(req, res, async () => {
    const { videoId } = req.query;
    if (!videoId) return res.status(400).json({ error: 'videoId é obrigatório.' });

    const tokenKey = process.env.BUNNY_TOKEN_KEY;
    const cdnHostname = process.env.BUNNY_CDN_HOSTNAME;

    if (!cdnHostname) {
      return res.status(500).json({ error: 'BUNNY_CDN_HOSTNAME não configurado no servidor.' });
    }
    // Fail-closed: sem BUNNY_TOKEN_KEY não servimos URL pública — a Token Auth do Bunny é obrigatória.
    if (!tokenKey) {
      logger.error('[Bunny] BUNNY_TOKEN_KEY ausente — recusando signed-url (fail-closed).');
      return res.status(503).json({ error: 'Streaming indisponível: token de mídia não configurado.' });
    }

    // Só assinamos vídeos que pertencem a um episódio conhecido (evita assinar
    // IDs arbitrários) E publicado — episódio draft/processing (ou publicado
    // numa série ainda não publicada) só é assinado pro admin ou pro dono do
    // canal da série (Fase 5 Bloco 1, Task 2 — "Drafts invisíveis ao
    // público"; mesmo critério de routes/content.js via utils/ownership).
    try {
      // Fase 5, Bloco 2, Task 5: populate += content_rating tags (serieVisivelPara
      // LANÇA sem os dois — fail-closed).
      const episode = await Episode.findOne({ bunnyVideoId: videoId })
        .select('isPremium status seriesId')
        .populate('seriesId', 'title cover_image isPublished channelId content_rating tags isPremium isFechada bilhetePrecoCents')
        .lean();
      if (!episode) return res.status(404).json({ error: 'Vídeo não encontrado.' });

      const publicado = episode.status === 'published' && !!episode.seriesId && episode.seriesId.isPublished === true;
      if (!publicado) {
        const podeVer = episode.seriesId && await podeVerRascunho(req.user, episode.seriesId.channelId);
        if (!podeVer) return res.status(404).json({ error: 'Vídeo não encontrado.' });
      } else {
        // Fase 6, T1: assinar a URL é ENTREGAR o vídeo — a mesma porta do
        // detalhe do episódio decide aqui, senão o Premium cairia por fora
        // (bastava pedir a URL assinada direto).
        const autorizacao = await autorizarConteudo(req.user, { serie: episode.seriesId, episodio: episode });
        if (!autorizacao.ok) {
          if (autorizacao.motivo === 'classificacao') {
            return res.status(404).json({ error: 'Vídeo não encontrado.' });
          }
          return responderBloqueio(res, autorizacao.motivo, episode.seriesId);
        }
      }
    } catch (err) {
      logger.error('[Bunny] Erro ao verificar acesso ao vídeo', err);
      return res.status(500).json({ error: 'Erro ao verificar acesso.' });
    }

    // Expira em 4 horas
    const expires = Math.floor(Date.now() / 1000) + 14400;

    // Bunny CDN Basic Token Authentication: Base64URL(MD5(tokenKey + tokenPath + expires)).
    // Assina pro DIRETÓRIO do vídeo (token_path), pra que o mesmo token cubra o playlist
    // master, as sub-playlists por resolução (/480p/video.m3u8 etc.) e os segmentos .ts —
    // tudo que o hls.js requisita reusando o mesmo token via xhrSetup. A conta mora em
    // utils/assinaturaCdnBunny.js (o vídeo do anúncio usa a mesma).
    const signedUrl = urlAssinada({ hostname: cdnHostname, chave: tokenKey, videoId, arquivo: 'playlist.m3u8', expira: expires });
    res.json({ signedUrl, expires });
  });
});

module.exports = router;
