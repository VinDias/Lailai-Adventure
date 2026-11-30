import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * Fase 7, frente B: a legenda do player de vídeo. O jsdom não desenha legenda,
 * então o desenho se confere no navegador (scripts/e2eFase7BC.cjs, passo 2).
 * Este teste guarda a causa do defeito achado nesse E2E em 30/11/2026: sem a
 * folga embaixo do <video> (que ocupa a tela inteira) o Chromium desenhava a
 * legenda na borda de baixo da tela, em letra enorme, cortada e atrás dos
 * botões. A folga e o tamanho da letra moram em src/index.css e o <video> do
 * player precisa da classe que os aplica.
 */
const raiz = resolve(__dirname, '../..');
const css = readFileSync(resolve(raiz, 'src/index.css'), 'utf8');
const player = readFileSync(resolve(raiz, 'components/VerticalPlayer.tsx'), 'utf8');

describe('legenda no player de vídeo (CSS)', () => {
  it('o <video> do player usa a classe player-video', () => {
    expect(player).toMatch(/<video[^>]*className="[^"]*\bplayer-video\b/);
  });
  it('player-video deixa folga embaixo para a legenda não ficar na borda da tela', () => {
    const bloco = css.match(/\.player-video\s*\{([^}]*)\}/);
    expect(bloco).not.toBeNull();
    expect(bloco![1]).toMatch(/padding-bottom:\s*calc\(\s*[\d.]+rem/);
  });
  it('a letra da legenda tem tamanho fixo (o padrão do Chromium é proporcional à tela inteira)', () => {
    const bloco = css.match(/\.player-video::cue\s*\{([^}]*)\}/);
    expect(bloco).not.toBeNull();
    expect(bloco![1]).toMatch(/font-size:\s*\d+px/);
  });
});
