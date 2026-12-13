/**
 * O hls.js pede sozinho os outros arquivos do vídeo (playlist de cada
 * resolução, segmentos .ts) com endereço relativo, SEM o token da URL
 * assinada: o Bunny responderia 403. Este `xhrSetup` repete token, expires e
 * token_path em cada um desses pedidos (a assinatura vale para a pasta do
 * vídeo; utils/assinaturaCdnBunny.js no servidor).
 *
 * É a mesma regra do player do episódio (components/VerticalPlayer.tsx,
 * initializePlayback; contrato em tests/frontend/videoXhrSetup.test.tsx).
 * Conserto numa vale para a outra.
 */
export function xhrSetupComToken(src: string): ((xhr: XMLHttpRequest, url: string) => void) | undefined {
  let token = '';
  let expires = '';
  let tokenPath = '';
  try {
    const u = new URL(src);
    token = u.searchParams.get('token') || '';
    expires = u.searchParams.get('expires') || '';
    tokenPath = u.searchParams.get('token_path') || '';
  } catch {
    return undefined;
  }
  if (!token || !expires) return undefined;
  const tp = tokenPath ? `&token_path=${encodeURIComponent(tokenPath)}` : '';
  return (xhr: XMLHttpRequest, url: string) => {
    if (!url.includes('token=')) {
      const sep = url.includes('?') ? '&' : '?';
      xhr.open('GET', `${url}${sep}token=${token}&expires=${expires}${tp}`, true);
    }
  };
}
