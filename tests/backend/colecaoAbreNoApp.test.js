/**
 * Abertura da coleção no app Android (projeto 806283 da 99): com o app
 * instalado o link /colecao/<id> abre no app, senão abre no site.
 *
 * Quem faz isso é o App Link do TWA (com.lorflux.twa, host www.lorflux.com):
 * o Android entrega ao app todo link https do domínio verificado, e a
 * verificação é o assetlinks.json. Não há filtro de caminho no TWA nem no
 * assetlinks, então a rota da coleção já está coberta, sem rebuild do app.
 *
 * GARANTE (o que mora no repositório): o assetlinks.json delega TODAS as URLs
 * ("handle_all_urls", sem restrição de caminho) ao pacote do app, e o manifest
 * web cobre a raiz do site, onde mora /colecao/<id>.
 * NÃO GARANTE: o filtro de intent do app já publicado nem a verificação do
 * Google no aparelho. Isso só se vê no aparelho com o app instalado
 * (docs/deploy-colecoes-2026-12-19/ROTEIRO.md); a chave de assinatura continua
 * conferida em assetLinksChaves.test.js.
 */
const fs = require('fs');
const path = require('path');

const publico = (...p) => path.join(__dirname, '../../public', ...p);

describe('a rota da coleção está coberta pelo App Link do app', () => {
  const links = JSON.parse(fs.readFileSync(publico('.well-known/assetlinks.json'), 'utf8'));

  it('o assetlinks delega todas as URLs do domínio ao app, sem filtro de caminho', () => {
    const doApp = links.filter(l => l.target && l.target.package_name === 'com.lorflux.twa');
    expect(doApp).toHaveLength(1);
    expect(doApp[0].relation).toContain('delegate_permission/common.handle_all_urls');
    expect(doApp[0].target.namespace).toBe('android_app');
    // O Digital Asset Links não tem campo de caminho: se alguém acrescentar um, a coleção pode sair da cobertura.
    expect(Object.keys(doApp[0]).sort()).toEqual(['relation', 'target']);
    expect(Object.keys(doApp[0].target).sort()).toEqual(['namespace', 'package_name', 'sha256_cert_fingerprints']);
  });

  it('o manifest web cobre a raiz do site (onde mora /colecao/<id>)', () => {
    const manifest = JSON.parse(fs.readFileSync(publico('manifest.json'), 'utf8'));
    expect(manifest.scope).toBe('/');
    expect(manifest.start_url).toBe('/');
  });

  it('o service worker não tira a página da coleção da rede (navegação é sempre network-first)', () => {
    const sw = fs.readFileSync(publico('service-worker.js'), 'utf8');
    expect(sw).not.toMatch(/colecao/i);
  });
});

// Relato do Vin (21/12/2026): app já aberto não ia para a coleção. O manifest
// pede ao Chrome que navegue a janela já aberta do app para o link novo; o
// site também ouve a launchQueue (tests/frontend/colecoesApp.test.tsx).
describe('app já aberto: o link novo navega a janela que está aberta', () => {
  it('o manifest web pede navigate-existing no launch_handler', () => {
    const manifest = JSON.parse(fs.readFileSync(publico('manifest.json'), 'utf8'));
    const modo = manifest.launch_handler && manifest.launch_handler.client_mode;
    const lista = Array.isArray(modo) ? modo : [modo];
    expect(lista[0]).toBe('navigate-existing');
  });
});
