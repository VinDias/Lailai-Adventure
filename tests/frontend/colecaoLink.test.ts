/**
 * Link único da coleção (projeto 806283): `/colecao/<id>`. Só o id de 24 hex é
 * aceito (o resto do site não pode ser tomado por esta rota) e o endereço
 * compartilhado é sempre o do www, o host que o app Android (TWA) captura.
 */
import { describe, it, expect } from 'vitest';
import { colecaoIdDaUrl, linkDaColecao } from '../../utils/colecaoLink';

const ID = '68b1f0a2c9d4e51234567890';

describe('colecaoIdDaUrl', () => {
  it('lê o id do caminho, com ou sem barra no fim', () => {
    expect(colecaoIdDaUrl(`/colecao/${ID}`)).toBe(ID);
    expect(colecaoIdDaUrl(`/colecao/${ID}/`)).toBe(ID);
  });
  it('ignora tudo que não é a rota da coleção', () => {
    for (const p of ['/', '', '/colecao', '/colecao/', '/colecao/lixo', `/colecao/${ID}/extra`, `/outra/${ID}`, `/colecoes/${ID}`, `/colecao/${ID}abc`, '/privacidade', '/redefinir-senha']) {
      expect([p, colecaoIdDaUrl(p)]).toEqual([p, null]);
    }
  });
});

describe('linkDaColecao', () => {
  it('no domínio da Lorflux o link é sempre o do www (o app só captura esse host)', () => {
    for (const hostname of ['www.lorflux.com', 'lorflux.com']) {
      expect(linkDaColecao(ID, { hostname, origin: `https://${hostname}` })).toBe(`https://www.lorflux.com/colecao/${ID}`);
    }
  });
  it('com a versão da coleção o link leva ?v= (o cartão das redes é guardado por endereço; capa nova = link novo)', () => {
    const loc = { hostname: 'lorflux.com', origin: 'https://lorflux.com' };
    expect(linkDaColecao(ID, loc, '1766500000000')).toBe(`https://www.lorflux.com/colecao/${ID}?v=1766500000000`);
    expect(linkDaColecao(ID, loc, '1766509999999')).not.toBe(linkDaColecao(ID, loc, '1766500000000'));
    expect(linkDaColecao(ID, loc)).toBe(`https://www.lorflux.com/colecao/${ID}`);
    expect(colecaoIdDaUrl(`/colecao/${ID}`)).toBe(ID); // o caminho segue o mesmo: ?v= não entra no pathname
  });
  it('em desenvolvimento usa a origem de onde se está', () => {
    expect(linkDaColecao(ID, { hostname: 'localhost', origin: 'http://localhost:5173' })).toBe(`http://localhost:5173/colecao/${ID}`);
  });
});
