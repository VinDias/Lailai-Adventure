/**
 * utils/colecaoLink: endereço completo vindo do Chrome (launchQueue) com o app
 * já aberto (relato do Vin, 21/12/2026).
 */
import { describe, it, expect, vi } from 'vitest';
import { colecaoIdDoEndereco, ouvirAberturaComAppAberto } from '../../utils/colecaoLink';

const ID = '6b2986b96ecc946e1d466bf3';

describe('colecaoIdDoEndereco', () => {
  it('aceita o link do www e do apex da Lorflux, e a própria origem', () => {
    expect(colecaoIdDoEndereco(`https://www.lorflux.com/colecao/${ID}`, 'https://www.lorflux.com')).toBe(ID);
    expect(colecaoIdDoEndereco(`https://lorflux.com/colecao/${ID}/`, 'https://www.lorflux.com')).toBe(ID);
    expect(colecaoIdDoEndereco(`http://localhost:5173/colecao/${ID}`, 'http://localhost:5173')).toBe(ID);
  });
  it('recusa outro domínio, http na Lorflux, caminho que não é coleção e lixo', () => {
    expect(colecaoIdDoEndereco(`https://lorflux.com.golpe.example/colecao/${ID}`, 'https://www.lorflux.com')).toBeNull();
    expect(colecaoIdDoEndereco(`http://www.lorflux.com/colecao/${ID}`, 'https://www.lorflux.com')).toBeNull();
    expect(colecaoIdDoEndereco('https://www.lorflux.com/', 'https://www.lorflux.com')).toBeNull();
    expect(colecaoIdDoEndereco('http://[::1', 'https://www.lorflux.com')).toBeNull();
  });
});

describe('ouvirAberturaComAppAberto', () => {
  it('sem launchQueue (site comum) não faz nada e não quebra', () => {
    const abrir = vi.fn();
    expect(() => ouvirAberturaComAppAberto(abrir, { location: { origin: 'https://www.lorflux.com' } })).not.toThrow();
    expect(abrir).not.toHaveBeenCalled();
  });
  it('com launchQueue, abre só quando o endereço é de coleção', () => {
    const abrir = vi.fn();
    let fn: any;
    ouvirAberturaComAppAberto(abrir, { launchQueue: { setConsumer: (f: any) => { fn = f; } }, location: { origin: 'https://www.lorflux.com' } });
    fn({ targetURL: 'https://www.lorflux.com/' });
    fn({ targetURL: null });
    fn({ targetURL: `https://www.lorflux.com/colecao/${ID}` });
    expect(abrir).toHaveBeenCalledTimes(1);
    expect(abrir).toHaveBeenCalledWith(ID);
  });
});
