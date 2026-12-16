/**
 * Mostra (ou grava, com --apply) o formato dos anúncios que ainda não têm um,
 * pela proporção da imagem. O servidor já faz isto sozinho ao subir; o script
 * serve para conferir antes do deploy. Regras: services/anuncioFormatoService.js.
 *
 * Uso: node scripts/classificarFormatoAnuncios.js            (só mostra)
 *      node scripts/classificarFormatoAnuncios.js --apply    (grava)
 */
const args = process.argv.slice(2);
if (args.some(a => a !== '--apply')) {
  console.error('Uso: node scripts/classificarFormatoAnuncios.js [--apply]');
  process.exit(1);
}
require('dotenv').config();
const mongoose = require('mongoose');
const { classificarAnunciosAntigos } = require('../services/anuncioFormatoService');

(async () => {
  const dryRun = !args.includes('--apply');
  await mongoose.connect(process.env.MONGO_URI || 'mongodb://localhost:27017/lorflux');
  const itens = await classificarAnunciosAntigos({ dryRun });
  for (const i of itens) console.log(`${i.formato || 'SEM FORMATO'}\t${i.titulo} (${i.id})\t${i.motivo}${i.gravado ? '\tgravado' : ''}`);
  console.log(`${itens.length} anúncio(s) sem formato.${dryRun ? ' Nada foi gravado (use --apply).' : ''}`);
  await mongoose.disconnect();
  process.exit(0);
})().catch(e => { console.error('Falhou:', e.message); process.exit(1); });
