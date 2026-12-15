/**
 * Formatos dos anúncios da Lorflux (projeto 805228 da 99, opção 2): cada
 * anúncio é de UM lugar do site.
 *  - 'banner': o banner horizontal dos feeds (components/Ads.tsx, quadro 16:9);
 *  - 'tela_cheia': o anúncio pulável antes do episódio e da leitura
 *    (components/AdComponent.tsx, quadro 9:16). É o único que toca vídeo.
 *
 * FONTE ÚNICA: a tela do cadastro importa pelo Vite, o servidor carrega pelo
 * `import()` dinâmico (services/anuncioFormatoService.js, routes/ads.js).
 * Só funções puras: nada de DOM, rede ou banco.
 *
 * As medidas são as que o cliente usa (conversa 17847630, 12/12/2026): banner
 * 401x228 e tela cheia 800x1280. 800x1280 é 10:16, um pouco mais larga que o
 * quadro 9:16; por isso a tela cheia aceita de 9:16 a 10:16.
 */

export const FORMATOS = ['banner', 'tela_cheia'];

// Folga nas pontas da faixa aceita: 401x228 (1,759) e 800x458 (1,747) são
// "16:9" (1,778) na prática.
const FOLGA = 0.03;

export const DADOS_DO_FORMATO = {
  banner: {
    nome: 'Banner de Feed',
    medida: '401x228 (16:9)',
    exemplo: '401x228, 800x450 ou 1280x720',
    onde: 'Aparece só nos banners dos feeds. Só imagem.',
    de: 16 / 9,
    ate: 16 / 9,
  },
  tela_cheia: {
    nome: 'Tela Cheia',
    medida: '800x1280 ou vídeo 9:16',
    exemplo: '800x1280, 720x1280 ou 1080x1920',
    onde: 'Aparece só no anúncio que pode ser pulado, antes do episódio e da leitura.',
    de: 9 / 16,
    ate: 10 / 16,
  },
};

const medida = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/**
 * A imagem tem a proporção do formato? null quando a medida ou o formato não
 * são conhecidos (não dá para dizer).
 * @param {{ largura?: number | null, altura?: number | null }} imagem
 * @param {string | null | undefined} formato
 * @returns {boolean | null}
 */
export function proporcaoServe({ largura, altura }, formato) {
  const l = medida(largura);
  const a = medida(altura);
  if (!l || !a || !FORMATOS.includes(formato)) return null;
  const { de, ate } = DADOS_DO_FORMATO[formato];
  const razao = l / a;
  return razao >= de * (1 - FOLGA) && razao <= ate * (1 + FOLGA);
}

/**
 * O aviso do cadastro quando a imagem não tem a proporção do formato
 * escolhido, ou null. É aviso, não trava: o admin ainda pode salvar.
 * @param {{ largura?: number | null, altura?: number | null }} imagem
 * @param {string | null | undefined} formato
 * @returns {string | null}
 */
export function avisoDeProporcao(imagem, formato) {
  if (proporcaoServe(imagem, formato) !== false) return null;
  const d = DADOS_DO_FORMATO[formato];
  const outro = FORMATOS.find(f => f !== formato && proporcaoServe(imagem, f));
  return `A imagem tem ${imagem.largura}x${imagem.altura} e não está na proporção do formato ${d.nome}: vai aparecer cortada, como na prévia. Use ${d.exemplo}${outro ? `, ou escolha o formato ${DADOS_DO_FORMATO[outro].nome}` : ''}.`;
}

/**
 * Formato de um anúncio que já existia, sem formato escolhido: com vídeo é
 * tela cheia (o banner não toca vídeo); senão vale a imagem, horizontal (ou
 * quadrada) é banner e vertical é tela cheia. null = não dá para saber.
 * @param {{ temVideo?: boolean, largura?: number | null, altura?: number | null }} anuncio
 * @returns {'banner' | 'tela_cheia' | null}
 */
export function classificarFormato({ temVideo, largura, altura }) {
  if (temVideo) return 'tela_cheia';
  const l = medida(largura);
  const a = medida(altura);
  if (!l || !a) return null;
  return l >= a ? 'banner' : 'tela_cheia';
}
