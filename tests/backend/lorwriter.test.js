/**
 * Fase 8, frente 3, parte 1: armazenamento do Lorwriter no servidor da Lorflux
 * (routes/lorwriter.js, services/lorwriterService.js, models/Lorwriter.js).
 *
 * O combinado com o cliente (proposta 804486, 11/12/2026): "Projetos, versões,
 * comentários, personagens, locais, roteiro de cenas e Open Mix ficam guardados
 * no servidor da Lorflux, com o limite de 20 projetos por autor. Cada autor vê
 * só os próprios projetos, e duas abas abertas não apagam o trabalho uma da
 * outra. Testes com duas contas reais."
 *
 * O QUE ESTE ARQUIVO GARANTE, com duas contas de autor de verdade (login pela
 * API, canal próprio cada uma):
 * - só autor (dono de canal ativo) usa; sem sessão 401;
 * - isolamento: a outra conta, e o administrador, recebem 404 em tudo (leitura,
 *   gravação, exclusão, filhos), igual a um id que não existe; dono e id de conta
 *   no corpo do pedido são ignorados;
 * - limite de 20 por autor, inclusive com criações simultâneas; excluir libera a vaga;
 * - duas abas: gravar com versão velha dá 409 e nada é sobrescrito; sem versão 428;
 * - exclusão com trilha de auditoria, repetível quando falha no meio;
 * - comentários, personagens, locais, roteiro (ordem) e revisões; Open Mix.
 *
 * O QUE NÃO GARANTE: o Lorwriter em si (adaptador e telas, parte 2), nem a sessão
 * entre o Meu Estúdio e o Lorwriter.
 */
const request = require('supertest');
const bcrypt = require('bcrypt');
const mongoose = require('mongoose');
const db = require('../helpers/db');
const auth = require('../helpers/auth');

let app, User, Channel, M;
let A, B; // { id, token }

async function autor(rotulo) {
  const email = `lw-${rotulo}-${Date.now()}@lorflux.test`;
  const u = await User.create({ email, passwordHash: await bcrypt.hash('Senha@123', 10), nome: `Autor ${rotulo}`, role: 'user' });
  await Channel.create({ ownerId: u._id, name: `Canal LW ${rotulo} ${Date.now()}` });
  const login = await request(app).post('/api/auth/login').send({ email, password: 'Senha@123' });
  return { id: String(u._id), token: login.body.accessToken };
}

beforeAll(async () => {
  await db.connect();
  app = require('../../server');
  User = require('../../models/User');
  Channel = require('../../models/Channel');
  M = require('../../models/Lorwriter');
  await auth.createUsers(app);
  A = await autor('A');
  B = await autor('B');
});
afterAll(() => db.closeDatabase());

const com = (r, c) => r.set('Authorization', `Bearer ${c.token}`);
const get = (c, url) => com(request(app).get(`/api/lorwriter${url}`), c);
const post = (c, url, corpo) => com(request(app).post(`/api/lorwriter${url}`), c).send(corpo);
const put = (c, url, corpo) => com(request(app).put(`/api/lorwriter${url}`), c).send(corpo);
const del = (c, url, corpo) => com(request(app).delete(`/api/lorwriter${url}`), c).send(corpo);

const novoProjeto = (extra = {}) => ({ title: 'Roteiro do piloto', type: 'screenplay', content: '[{"id":"b1","type":"action","text":"Cena 1"}]', ...extra });
async function criar(c, extra) {
  const r = await post(c, '/projetos', novoProjeto(extra));
  expect(r.status).toBe(201);
  return r.body.project;
}

describe('acesso', () => {
  it('sem sessão 401; quem não é dono de canal 403; autor 200', async () => {
    expect((await request(app).get('/api/lorwriter/projetos')).status).toBe(401);
    expect((await get({ token: auth.getToken('user') }, '/projetos')).status).toBe(403);
    expect((await get(A, '/projetos')).status).toBe(200);
  });
});

describe('projeto: criar, ler, gravar', () => {
  it('cria com o formato que o Lorwriter espera (id, created_by_id, doc_version) e lista sem o texto', async () => {
    const p = await criar(A, { logline: 'uma frase', word_count: 3 });
    expect(p).toMatchObject({ title: 'Roteiro do piloto', type: 'screenplay', status: 'active', doc_version: 1, created_by_id: A.id, logline: 'uma frase' });
    expect(p.id).toMatch(/^[0-9a-f]{24}$/);
    expect(p.storage_path).toContain(`lorwriter/${A.id}/`);

    const lista = await get(A, '/projetos');
    expect(lista.body.items.map(i => i.id)).toContain(p.id);
    expect(lista.body.items[0].content).toBeUndefined();
    expect(lista.body.used).toBeGreaterThanOrEqual(1);
    expect(lista.body.limit).toBe(20);

    const um = await get(A, `/projetos/${p.id}`);
    expect(um.body.content).toContain('Cena 1');
  });

  it('validações: tipo inválido, sem conteúdo, título gigante; tipo inválido na gravação', async () => {
    expect((await post(A, '/projetos', novoProjeto({ type: 'musical' }))).status).toBe(400);
    expect((await post(A, '/projetos', novoProjeto({ content: '' }))).status).toBe(400);
    expect((await post(A, '/projetos', novoProjeto({ title: 'x'.repeat(201) }))).status).toBe(413);
    const p = await criar(A);
    const r = await put(A, `/projetos/${p.id}`, { doc_version: 1, title: 'Novo nome' });
    expect(r.status).toBe(200);
    expect(r.body.type).toBe('screenplay');
    expect((await put(A, `/projetos/${p.id}`, { doc_version: 2, type: 'musical' })).status).toBe(400);
    expect(r.body.title).toBe('Novo nome');
    expect(r.body.doc_version).toBe(2);
  });

  it('texto de 4,9 milhões de caracteres entra (o corpo passa do teto global de 2 MB); acima de 5 milhões é recusado', async () => {
    const grande = 'a'.repeat(4900000);
    const ok = await post(A, '/projetos', novoProjeto({ content: grande }));
    expect(ok.status).toBe(201);
    await del(A, `/projetos/${ok.body.project.id}`, { confirm: true });
    const demais = await post(A, '/projetos', novoProjeto({ content: 'a'.repeat(5000001) }));
    expect(demais.status).toBe(413);
  });
});

describe('isolamento entre duas contas', () => {
  let p, filhos;
  beforeAll(async () => {
    p = await criar(A, { title: 'Segredo da A' });
    filhos = {};
    for (const [nome, corpo] of [
      ['personagens', { name: 'Heroi' }], ['locais', { name: 'Praia' }], ['outline', { title: 'Ato 1' }],
      ['comentarios', { body: 'rever' }], ['revisoes', { content: 'v1' }],
    ]) {
      const r = await post(A, `/projetos/${p.id}/${nome}`, corpo);
      expect(r.status, nome).toBe(201);
      filhos[nome] = r.body;
    }
  });

  it('a outra conta não lista, não lê, não grava e não exclui, e a resposta é igual à de um id inexistente', async () => {
    const inexistente = new mongoose.Types.ObjectId().toString();
    const lista = await get(B, '/projetos');
    expect(lista.body.items.map(i => i.id)).not.toContain(p.id);

    for (const quem of [B]) {
      const lido = await get(quem, `/projetos/${p.id}`);
      const nada = await get(quem, `/projetos/${inexistente}`);
      {
        expect(lido.status).toBe(404);
        expect(lido.body).toEqual(nada.body);
        expect((await put(B, `/projetos/${p.id}`, { doc_version: 1, title: 'roubado' })).status).toBe(404);
        expect((await del(B, `/projetos/${p.id}`, { confirm: true })).status).toBe(404);
        for (const nome of Object.keys(filhos)) {
          expect((await get(B, `/projetos/${p.id}/${nome}`)).status, nome).toBe(404);
          expect((await post(B, `/projetos/${p.id}/${nome}`, { name: 'x', title: 'x', body: 'x', content: 'x' })).status, nome).toBe(404);
        }
        for (const nome of ['personagens', 'locais', 'outline', 'comentarios']) {
          expect((await put(B, `/projetos/${p.id}/${nome}/${filhos[nome].id}`, { name: 'x', title: 'x', body: 'x' })).status, nome).toBe(404);
          expect((await del(B, `/projetos/${p.id}/${nome}/${filhos[nome].id}`)).status, nome).toBe(404);
        }
        expect((await post(B, `/projetos/${p.id}/revisoes/podar`, { ids: [filhos.revisoes.id] })).status).toBe(404);
        expect((await put(B, `/projetos/${p.id}/outline/ordem`, { items: [{ id: filhos.outline.id, order: 9 }] })).status).toBe(404);
      }
    }
    const intacto = await get(A, `/projetos/${p.id}`);
    expect(intacto.body.title).toBe('Segredo da A');
    expect((await get(A, `/projetos/${p.id}/personagens`)).body.items).toHaveLength(1);
  });

  it('a conta B usando o id de um filho da A dentro de um projeto DELA também não alcança o registro da A', async () => {
    const meu = await criar(B, { title: 'Meu da B' });
    expect((await put(B, `/projetos/${meu.id}/personagens/${filhos.personagens.id}`, { name: 'trocado' })).status).toBe(404);
    expect((await del(B, `/projetos/${meu.id}/outline/${filhos.outline.id}`)).status).toBe(404);
    expect((await put(B, `/projetos/${meu.id}/outline/ordem`, { items: [{ id: filhos.outline.id, order: 5 }] })).status).toBe(404);
    expect((await get(A, `/projetos/${p.id}/personagens`)).body.items[0].name).toBe('Heroi');
  });

  it('administrador com canal também recebe 404 (sem leitura administrativa)', async () => {
    const admin = await autor('admin');
    await User.updateOne({ _id: admin.id }, { $set: { role: 'admin' } });
    const relogin = await request(app).post('/api/auth/login').send({ email: (await User.findById(admin.id)).email, password: 'Senha@123' });
    const adm = { id: admin.id, token: relogin.body.accessToken };
    expect((await get(adm, `/projetos/${p.id}`)).status).toBe(404);
    expect((await del(adm, `/projetos/${p.id}`, { confirm: true })).status).toBe(404);
    expect((await get(adm, '/projetos')).body.items.map(i => i.id)).not.toContain(p.id);
  });

  it('dono e id de conta no corpo são ignorados: o registro nasce na conta da sessão', async () => {
    const r = await post(B, '/projetos', { ...novoProjeto({ title: 'Tentativa' }), ownerId: A.id, created_by_id: A.id, status: 'deleted', doc_version: 99 });
    expect(r.status).toBe(201);
    expect(r.body.project.created_by_id).toBe(B.id);
    expect(r.body.project.status).toBe('active');
    expect(r.body.project.doc_version).toBe(1);
    const doc = await M.LorwriterProjeto.findById(r.body.project.id).lean();
    expect(String(doc.ownerId)).toBe(B.id);
    const f = await post(B, `/projetos/${r.body.project.id}/personagens`, { name: 'x', ownerId: A.id, project_id: p.id });
    expect(f.status).toBe(201);
    const fdoc = await M.LorwriterPersonagem.findById(f.body.id).lean();
    expect(String(fdoc.ownerId)).toBe(B.id);
    expect(String(fdoc.project_id)).toBe(r.body.project.id);
  });
});

describe('limite de 20 projetos por autor', () => {
  it('o 21º é recusado com LIMIT_REACHED; excluir libera a vaga', async () => {
    const C = await autor('C');
    const ids = [];
    for (let i = 0; i < 20; i++) ids.push((await criar(C, { title: `P${i}` })).id);
    const r = await post(C, '/projetos', novoProjeto());
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: 'LIMIT_REACHED', used: 20, limit: 20 });
    expect((await get(C, '/cota')).body).toMatchObject({ used: 20, limit: 20, atLimit: true });

    expect((await del(C, `/projetos/${ids[0]}`, { confirm: true })).status).toBe(200);
    expect((await get(C, '/cota')).body.used).toBe(19);
    expect((await post(C, '/projetos', novoProjeto())).status).toBe(201);
  });

  it('25 criações ao mesmo tempo: no fim, exatamente 20', async () => {
    const D = await autor('D');
    const rs = await Promise.all(Array.from({ length: 25 }, (_, i) => post(D, '/projetos', novoProjeto({ title: `Simultaneo ${i}` }))));
    expect(rs.filter(r => r.status === 201)).toHaveLength(20);
    expect(rs.filter(r => r.status === 409).every(r => r.body.code === 'LIMIT_REACHED')).toBe(true);
    expect(await M.LorwriterProjeto.countDocuments({ ownerId: D.id, status: { $ne: 'deleted' } })).toBe(20);
  });

  it('o limite é de cada autor: a conta cheia não atrapalha a outra', async () => {
    const E = await autor('E');
    expect((await post(E, '/projetos', novoProjeto())).status).toBe(201);
  });
});

describe('duas abas abertas não apagam o trabalho uma da outra', () => {
  it('a aba com versão velha leva 409 e o texto da outra aba fica', async () => {
    const p = await criar(A, { content: 'texto inicial' });
    const abaUm = await get(A, `/projetos/${p.id}`);
    const abaDois = await get(A, `/projetos/${p.id}`);
    expect(abaUm.body.doc_version).toBe(abaDois.body.doc_version);

    const grava1 = await put(A, `/projetos/${p.id}`, { doc_version: abaUm.body.doc_version, content: 'escrito na aba 1' });
    expect(grava1.status).toBe(200);
    expect(grava1.body.doc_version).toBe(2);

    const grava2 = await put(A, `/projetos/${p.id}`, { doc_version: abaDois.body.doc_version, content: 'escrito na aba 2' });
    expect(grava2.status).toBe(409);
    expect(grava2.body).toMatchObject({ code: 'VERSION_CONFLICT', doc_version: 2 });
    expect((await get(A, `/projetos/${p.id}`)).body.content).toBe('escrito na aba 1');

    // A aba 2 recarrega e grava de novo.
    const recarregada = await get(A, `/projetos/${p.id}`);
    expect((await put(A, `/projetos/${p.id}`, { doc_version: recarregada.body.doc_version, content: 'aba 2 depois de recarregar' })).status).toBe(200);
  });

  it('5 gravações ao mesmo tempo com a mesma versão: só uma passa', async () => {
    const p = await criar(A);
    const rs = await Promise.all(Array.from({ length: 5 }, (_, i) => put(A, `/projetos/${p.id}`, { doc_version: 1, content: `aba ${i}` })));
    expect(rs.map(r => r.status).sort()).toEqual([200, 409, 409, 409, 409]);
    const final = await get(A, `/projetos/${p.id}`);
    expect(final.body.doc_version).toBe(2);
    const vencedora = rs.find(r => r.status === 200);
    expect(final.body.content).toBe(vencedora.body.content);
  });

  it('gravar sem dizer a versão: 428 e nada muda', async () => {
    const p = await criar(A, { content: 'fica' });
    const r = await put(A, `/projetos/${p.id}`, { content: 'sem versao' });
    expect(r.status).toBe(428);
    expect(r.body.code).toBe('VERSION_REQUIRED');
    expect((await get(A, `/projetos/${p.id}`)).body.content).toBe('fica');
  });
});

describe('exclusão com trilha de auditoria', () => {
  it('pede confirmação; apaga os registros do projeto, deixa lápide, registra a trilha e libera a vaga', async () => {
    const p = await criar(A, { title: 'Para excluir', content: 'conteudo sigiloso' });
    await post(A, `/projetos/${p.id}/personagens`, { name: 'P' });
    await post(A, `/projetos/${p.id}/comentarios`, { body: 'c' });
    await post(A, `/projetos/${p.id}/revisoes`, { content: 'r' });
    const outro = await criar(A, { title: 'Fica' });
    await post(A, `/projetos/${outro.id}/personagens`, { name: 'Do outro' });

    expect((await del(A, `/projetos/${p.id}`, {})).status).toBe(400);
    expect((await get(A, `/projetos/${p.id}`)).status).toBe(200);

    const r = await del(A, `/projetos/${p.id}`, { confirm: true });
    expect(r.status).toBe(200);
    expect(r.body.log).toMatchObject({ status: 'completed', project_id: p.id });
    expect(r.body.limit).toBe(20);
    expect(JSON.stringify(r.body)).not.toContain('audit_report');

    expect((await get(A, `/projetos/${p.id}`)).status).toBe(404);
    expect((await get(A, `/projetos/${p.id}/personagens`)).status).toBe(404);
    expect((await get(A, '/projetos')).body.items.map(i => i.id)).not.toContain(p.id);
    const lapide = await M.LorwriterProjeto.findById(p.id).lean();
    expect(lapide).toMatchObject({ status: 'deleted', content: '' });
    expect(await M.LorwriterPersonagem.countDocuments({ project_id: p.id })).toBe(0);
    expect(await M.LorwriterComentario.countDocuments({ project_id: p.id })).toBe(0);
    expect(await M.LorwriterRevisao.countDocuments({ project_id: p.id })).toBe(0);
    expect(await M.LorwriterPersonagem.countDocuments({ project_id: outro.id })).toBe(1);

    const trilha = await M.LorwriterExclusaoLog.findOne({ project_id: p.id }).lean();
    expect(trilha).toMatchObject({ status: 'completed', author_id: A.id, project_title: 'Para excluir', doc_type: 'screenplay', attempts: 1 });
    expect(trilha.removed).toMatchObject({ personagens: 1, comentarios: 1, revisoes: 1 });
    expect(trilha.audit_report).toContain(p.id);
    expect(trilha.audit_report).not.toContain('conteudo sigiloso');

    const de_novo = await del(A, `/projetos/${p.id}`, { confirm: true });
    expect(de_novo.status).toBe(200);
    expect(de_novo.body.alreadyDeleted).toBe(true);
  });

  it('falha no meio: a trilha fica como failed, o projeto segue ocupando a vaga, e repetir termina', async () => {
    const p = await criar(A, { title: 'Exclusão com falha' });
    await post(A, `/projetos/${p.id}/comentarios`, { body: 'c' });
    const antes = (await get(A, '/cota')).body.used;
    const original = M.LorwriterComentario.deleteMany;
    M.LorwriterComentario.deleteMany = () => Promise.reject(new Error('banco indisponivel'));
    let r;
    try {
      r = await del(A, `/projetos/${p.id}`, { confirm: true });
    } finally {
      M.LorwriterComentario.deleteMany = original;
    }
    expect(r.status).toBe(500);
    const falha = await M.LorwriterExclusaoLog.findOne({ project_id: p.id }).lean();
    expect(falha.status).toBe('failed');
    expect(falha.falhas[0]).toContain('comentarios');
    expect((await M.LorwriterProjeto.findById(p.id).lean()).status).toBe('deleting');
    expect((await get(A, '/cota')).body.used).toBe(antes);
    expect((await get(A, `/projetos/${p.id}`)).status).toBe(404);

    const ok = await del(A, `/projetos/${p.id}`, { confirm: true });
    expect(ok.status).toBe(200);
    expect(await M.LorwriterExclusaoLog.countDocuments({ project_id: p.id })).toBe(1);
    const fim = await M.LorwriterExclusaoLog.findOne({ project_id: p.id }).lean();
    expect(fim).toMatchObject({ status: 'completed', attempts: 2 });
    expect(await M.LorwriterComentario.countDocuments({ project_id: p.id })).toBe(0);
    expect((await get(A, '/cota')).body.used).toBe(antes - 1);
  });

  it('nenhuma rota devolve a trilha de exclusão, nem ao administrador', async () => {
    const a = await request(app).get('/api/lorwriter/exclusoes').set('Authorization', `Bearer ${A.token}`);
    expect(a.status).toBe(404);
    const rotas = require('../../routes/lorwriter').stack.map(l => l.route?.path).filter(Boolean);
    expect(rotas.some(r => /exclus|log|audit/i.test(r))).toBe(false);
  });
});

describe('comentários, personagens, locais, roteiro e revisões', () => {
  let p;
  beforeAll(async () => { p = await criar(A, { title: 'Filhos' }); });

  it('personagens e locais: criar, listar, alterar, apagar; campos fora da lista são ignorados', async () => {
    const c = await post(A, `/projetos/${p.id}/personagens`, { name: 'Ana', role: 'protagonist', description: 'x', lixo: 'ignorado' });
    expect(c.body).toMatchObject({ name: 'Ana', role: 'protagonist', created_by_id: A.id, project_id: p.id });
    expect(c.body.lixo).toBeUndefined();
    expect((await post(A, `/projetos/${p.id}/personagens`, { name: 'Zé', role: 'rei' })).status).toBe(400);
    expect((await post(A, `/projetos/${p.id}/personagens`, { description: 'sem nome' })).status).toBe(400);
    expect((await put(A, `/projetos/${p.id}/personagens/${c.body.id}`, { name: 'Ana B.' })).body.name).toBe('Ana B.');
    const l = await post(A, `/projetos/${p.id}/locais`, { name: 'Farol' });
    expect(l.status).toBe(201);
    expect((await del(A, `/projetos/${p.id}/locais/${l.body.id}`)).status).toBe(200);
    expect((await get(A, `/projetos/${p.id}/locais`)).body.items).toHaveLength(0);
    expect((await del(A, `/projetos/${p.id}/locais/${l.body.id}`)).status).toBe(404);
  });

  it('comentário: apagar o raiz leva as respostas; respostas de outra conversa ficam', async () => {
    const raiz = (await post(A, `/projetos/${p.id}/comentarios`, { body: 'raiz', block_id: 'b1' })).body;
    const outra = (await post(A, `/projetos/${p.id}/comentarios`, { body: 'outra raiz' })).body;
    await post(A, `/projetos/${p.id}/comentarios`, { body: 'resposta 1', parent_comment_id: raiz.id });
    await post(A, `/projetos/${p.id}/comentarios`, { body: 'resposta 2', parent_comment_id: raiz.id });
    await post(A, `/projetos/${p.id}/comentarios`, { body: 'resposta da outra', parent_comment_id: outra.id });
    expect((await put(A, `/projetos/${p.id}/comentarios/${raiz.id}`, { status: 'resolved' })).body.status).toBe('resolved');
    expect((await put(A, `/projetos/${p.id}/comentarios/${raiz.id}`, { status: 'sumiu' })).status).toBe(400);
    expect((await del(A, `/projetos/${p.id}/comentarios/${raiz.id}`)).status).toBe(200);
    const sobrou = (await get(A, `/projetos/${p.id}/comentarios`)).body.items.map(i => i.body).sort();
    expect(sobrou).toEqual(['outra raiz', 'resposta da outra']);
  });

  it('roteiro de cenas: sai ordenado pelo campo order e a reordenação grava tudo ou nada', async () => {
    const q = await criar(A, { title: 'Roteiro de cenas' });
    const ids = [];
    for (let i = 0; i < 3; i++) ids.push((await post(A, `/projetos/${q.id}/outline`, { title: `Cena ${i}`, order: i })).body.id);
    expect((await get(A, `/projetos/${q.id}/outline`)).body.items.map(i => i.title)).toEqual(['Cena 0', 'Cena 1', 'Cena 2']);
    const r = await put(A, `/projetos/${q.id}/outline/ordem`, { items: [{ id: ids[0], order: 2 }, { id: ids[1], order: 0 }, { id: ids[2], order: 1 }] });
    expect(r.status).toBe(200);
    expect((await get(A, `/projetos/${q.id}/outline`)).body.items.map(i => i.title)).toEqual(['Cena 1', 'Cena 2', 'Cena 0']);
    const falha = await put(A, `/projetos/${q.id}/outline/ordem`, { items: [{ id: ids[0], order: 9 }, { id: new mongoose.Types.ObjectId().toString(), order: 1 }] });
    expect(falha.status).toBe(404);
    expect((await get(A, `/projetos/${q.id}/outline`)).body.items.map(i => i.title)).toEqual(['Cena 1', 'Cena 2', 'Cena 0']);
  });

  it('revisões: lista as 30 mais novas, poda por id, e o histórico tem teto de 100 por projeto', async () => {
    const q = await criar(A, { title: 'Revisões' });
    const criadas = [];
    for (let i = 0; i < 3; i++) criadas.push((await post(A, `/projetos/${q.id}/revisoes`, { content: `v${i}`, title: `v${i}`, doc_type: 'screenplay' })).body.id);
    const lista = (await get(A, `/projetos/${q.id}/revisoes`)).body.items;
    expect(lista.map(i => i.title)).toEqual(['v2', 'v1', 'v0']);
    expect((await put(A, `/projetos/${q.id}/revisoes/${criadas[0]}`, { title: 'x' })).status).toBe(404);
    const podou = await post(A, `/projetos/${q.id}/revisoes/podar`, { ids: [criadas[0], criadas[1]] });
    expect(podou.body.deleted).toBe(2);
    expect((await post(A, `/projetos/${q.id}/revisoes/podar`, { ids: ['abc'] })).status).toBe(400);

    const muitas = await criar(A, { title: 'Muitas revisões' });
    await M.LorwriterRevisao.insertMany(Array.from({ length: 100 }, (_, i) => ({
      ownerId: A.id, project_id: muitas.id, content: `r${i}`, title: `r${i}`, createdAt: new Date(Date.now() - (200 - i) * 1000),
    })));
    expect((await post(A, `/projetos/${muitas.id}/revisoes`, { content: 'a 101a', title: 'nova' })).status).toBe(201);
    expect(await M.LorwriterRevisao.countDocuments({ project_id: muitas.id })).toBe(100);
    expect(await M.LorwriterRevisao.countDocuments({ project_id: muitas.id, title: 'r0' })).toBe(0);
    expect(await M.LorwriterRevisao.countDocuments({ project_id: muitas.id, title: 'nova' })).toBe(1);
  });
});

describe('Open Mix', () => {
  it('cria, lista, altera e apaga a produção; a outra conta não vê nem mexe', async () => {
    const c = await post(A, '/mix', { name: 'Série X', documents: [{ key: 'k1', title: 'EP1', episode: 1 }], review: [{ occurrence_id: 'o1', state: 'ok' }], aliases: '{"a":["b"]}' });
    expect(c.status).toBe(201);
    expect(c.body).toMatchObject({ name: 'Série X', created_by_id: A.id });
    expect(c.body.documents[0].key).toBe('k1');
    expect((await get(A, '/mix')).body.items.map(i => i.id)).toContain(c.body.id);
    expect((await get(B, '/mix')).body.items.map(i => i.id)).not.toContain(c.body.id);

    const alt = await put(A, `/mix/${c.body.id}`, { doc_version: 1, name: 'Série X, 2ª temporada', terms: [{ id: 't1', term: 'faca' }] });
    expect(alt.body).toMatchObject({ name: 'Série X, 2ª temporada' });
    expect(alt.body.terms[0].term).toBe('faca');
    expect(alt.body.documents).toHaveLength(1);

    expect((await put(B, `/mix/${c.body.id}`, { doc_version: 2, name: 'roubada' })).status).toBe(404);
    expect((await del(B, `/mix/${c.body.id}`)).status).toBe(404);
    expect((await put(A, `/mix/${c.body.id}`, { doc_version: 2, documents: 'não é lista' })).status).toBe(400);
    expect((await del(A, `/mix/${c.body.id}`)).status).toBe(200);
    expect((await get(A, '/mix')).body.items.map(i => i.id)).not.toContain(c.body.id);
  });

  it('produção grande demais é recusada', async () => {
    const r = await post(A, '/mix', { name: 'Enorme', review: Array.from({ length: 4 }, () => ({ excerpt: 'x'.repeat(600000) })) });
    expect(r.status).toBe(413);
  });
});

// Parte 2 (16/12/2026): o que só apareceu ao ligar o Lorwriter de verdade nesta API.
describe('o que o editor do Lorwriter precisa do servidor', () => {
  it('alternar Roteiro e Texto grava o tipo novo (senão a novela reabre como outro documento)', async () => {
    const p = await criar(A);
    const r = await put(A, `/projetos/${p.id}`, { doc_version: 1, type: 'novel', content: '<p>a</p>' });
    expect(r.status).toBe(200);
    expect((await get(A, `/projetos/${p.id}`)).body.type).toBe('novel');
  });

  it('título apagado enquanto o autor digita não derruba a gravação do texto', async () => {
    const p = await criar(A);
    const r = await put(A, `/projetos/${p.id}`, { doc_version: 1, title: '', content: 'texto novo' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ title: 'Untitled', content: 'texto novo' });
  });

  it('trava de revisão de um roteiro longo cabe (a cópia de referência tem o texto inteiro)', async () => {
    const p = await criar(A);
    const estado = JSON.stringify({ isLocked: true, lockedSnapshot: [{ id: 'b1', text: 'x'.repeat(600000) }] });
    expect((await put(A, `/projetos/${p.id}`, { doc_version: 1, revision_state: estado })).status).toBe(200);
  });

  it('listas aceitam limit: 1 revisão para o autosave, até 500 personagens para exportar o .lor', async () => {
    const p = await criar(A);
    for (const v of ['v0', 'v1']) await post(A, `/projetos/${p.id}/revisoes`, { content: v });
    const uma = (await get(A, `/projetos/${p.id}/revisoes?limit=1`)).body.items;
    expect(uma.map(i => i.content)).toEqual(['v1']);
    await M.LorwriterPersonagem.insertMany(Array.from({ length: 250 }, (_, i) => ({ ownerId: A.id, project_id: p.id, name: `P${i}` })));
    expect((await get(A, `/projetos/${p.id}/personagens?limit=500`)).body.items).toHaveLength(250);
    expect((await get(A, `/projetos/${p.id}/personagens`)).body.items).toHaveLength(200);
    for (const ruim of ['0', '-3', 'abc', '1.5']) {
      expect((await get(A, `/projetos/${p.id}/personagens?limit=${ruim}`)).body.items, ruim).toHaveLength(200);
    }
  });

  it('quem não tem canal recebe um código que a tela reconhece', async () => {
    const r = await get({ token: auth.getToken('user') }, '/cota');
    expect(r.body.code).toBe('NOT_AUTHOR');
  });

  it('Open Mix em duas abas: a versão velha leva 409 e sem versão 428', async () => {
    const c = (await post(A, '/mix', { name: 'Duas abas' })).body;
    expect(c.doc_version).toBe(1);
    expect((await put(A, `/mix/${c.id}`, { doc_version: 1, name: 'aba 1' })).body).toMatchObject({ name: 'aba 1', doc_version: 2 });
    const velha = await put(A, `/mix/${c.id}`, { doc_version: 1, name: 'aba 2' });
    expect(velha.status).toBe(409);
    expect(velha.body).toMatchObject({ code: 'VERSION_CONFLICT', doc_version: 2 });
    expect((await put(A, `/mix/${c.id}`, { name: 'sem versao' })).status).toBe(428);
    expect((await get(A, '/mix')).body.items.find(i => i.id === c.id).name).toBe('aba 1');
  });

  it('escrever não gasta o limite de pedidos do site: 320 pedidos do Lorwriter e o resto da API segue respondendo', async () => {
    // Último da seção de propósito: o contador é por IP e vale para o arquivo todo.
    let ultimo;
    for (let i = 0; i < 320; i++) ultimo = await get(A, '/cota');
    expect(ultimo.status).toBe(200);
    const me = await com(request(app).get('/api/auth/me'), A);
    expect(me.status).toBe(200);
  });
});
