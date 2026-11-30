# Andamento da Fase 7, frentes B e C (30/11/2026)

Escopo combinado na 99 em 30/11: B R$ 800 + C R$ 650 + tela cheia automática no player de vídeo R$ 70 = R$ 1.520, 19 dias úteis, pagamento na entrega. Este trabalho foi adiantado SÓ no código local, só com o que não depende das 4 respostas do cliente. Nada foi publicado, nada foi enviado ao cliente, nada tocou a VPS, o Stripe real, a Play ou o banco de produção.

## Onde está o código

| Branch | Base | Commit | O que tem |
|---|---|---|---|
| `feat/fase7-b-video` | `origin/main` (ddcc0e6) | `1a02399` | B1 legendas, B2 capas por idioma, tela cheia automática |
| `feat/fase7-c-bilhete` | `feat/fase7-b-video` | ver `git log` (um commit de C e este documento) | C1, C2, C3, C4, C6 |

C foi feita SOBRE o B de propósito: as duas frentes mexem nos mesmos arquivos (`models/Series.js`, `server.js`, `i18n/translations.ts`, `services/api.ts`, `types.ts`, `routes/content.js`, `components/Admin/AdminDashboard.tsx`) e a ordem B depois C mescla sem conflito. Para mesclar só o C, o B precisa vir antes.

Worktrees: `Lailai-Adventure/.claude/worktrees/fase7-b` e `.../fase7-c`.

## O que ficou pronto

### Frente B (R$ 800 menos o item 3)

- **B1, legendas no player.** Um arquivo por idioma (PT-BR, English, Español, 中文) em cada episódio. Envio pelo admin (Gerenciar Conteúdo, botão de idiomas na linha do episódio) e pelo autor (Meu Estúdio, capítulo em rascunho). Aceita `.srt` e `.vtt` em UTF-8, até 1 MB; o servidor grava WebVTT. O player mostra o seletor "Sem legenda / PT-BR / English / Español / 中文" e já liga o idioma da interface da pessoa, se o episódio tiver legenda nele. O texto passa pela API, com a mesma porta de acesso do vídeo (episódio pago sem direito não entrega a legenda), e vai ao `<track>` como Blob. Rotas em `routes/midiaPorIdioma.js`, regras em `services/midiaPorIdiomaService.js`.
- **B2, capas por idioma.** Capa da obra (`Series.coverByLang`) e do episódio (`Episode.thumbnailByLang`), JPEG ou PNG até 5 MB, conferido pelo conteúdo. Sem a capa do idioma vale a original (`utils/capaPorIdioma.ts`). Aplicado em HQCine, VFilm, HiQua, Agenda, Busca, Favoritos, Canal e no Continuar. Troca e remoção apagam o arquivo antigo do Bunny; excluir episódio ou obra apaga também esses arquivos.
- **Extra, tela cheia automática no player de vídeo.** Reaproveita o hook do leitor de quadrinhos (`hooks/useTelaCheiaNaLeitura.ts`): só em aparelho de toque, pede tela cheia para a página inteira ao abrir (inclusive durante o anúncio, que é o toque que o navegador aceita), recusa do navegador não quebra nada e o primeiro toque no vídeo tenta de novo, o "voltar" do Android fecha o player de uma vez, fechar o player sai da tela cheia. Na prévia do moderador e no convite de conteúdo pago não pede. Com a página em tela cheia o botão de tela cheia do player some (sair por ele fecharia o player).

### Frente C (R$ 650 menos o item 5)

- **C1, compra avulsa.** Painel do admin (editar obra, bloco "Bilhete de Cinema"): obra fechada, preço em reais, selo Original, data de saída. Só obra fechada vende; preço de R$ 1 a R$ 500. No site, quem tem conta e não assina vê no convite "Comprar o bilhete desta obra · R$ 6,50"; o clique abre o Stripe Checkout (`mode: 'payment'`, BRL, mesma estrutura do Super Reader). O bilhete só é gravado no webhook, com assinatura conferida, só pago, idempotente por sessão, valor vindo do que foi pago. Volta do checkout em `/?bilhete=success`.
- **C2, acesso enquanto a obra estiver no catálogo.** A porta de autorização confere a publicação antes do bilhete: despublicar a obra corta o acesso de todos os compradores e republicar devolve, sem mexer nos bilhetes. Aviso de 15 dias: e-mail a quem comprou, uma vez por data de saída (`Series.licencaAte`), só obra licenciada, só dentro da janela; varredura de 6 em 6 horas. `GET /api/bilhete/me` já devolve `avisoDeSaida` para uma tela da Conta (a tela não foi feita, ver abaixo). O sistema NÃO despublica sozinho no dia da saída: quem tira a obra do ar continua sendo o administrador.
- **C3, selo Lorflux Original.** Campo `isOriginal`, ligado só pelo admin, selo nas listas e no detalhe das três abas. Original não tem data de saída (o painel recusa).
- **C4, repasse de 80%.** 80% do valor pago, congelado em cada compra (como o Super Reader). Relatório admin (`GET /api/admin/royalties/report`, painel Royalties e CSV) ganhou o bloco "Bilhete de Cinema", fora do pool mensal. Bilhete estornado fica de fora.
- **C6, testes de compra e entrega** com Stripe simulado (criação da sessão com um Stripe falso, webhook assinado de verdade com segredo de teste).
- LGPD: a exportação da conta lista os bilhetes; a exclusão da conta anonimiza o bilhete (some o vínculo pessoal, o repasse continua).

## O que espera as 4 respostas do cliente

1. **AdSense aprovado e ID do bloco, anúncio de terceiros e promoção Lorflux no mesmo espaço ou separados, receita do AdSense no repasse ou não:** tudo isso é o B3 (anúncios), que NÃO foi iniciado. Sem as respostas não dá nem para desenhar o cadastro e o relatório separados.
2. **Estorno do bilhete (7 dias de desistência):** o webhook NÃO trata `charge.refunded`. O ponto de extensão existe e está testado: `bilheteService.revogarBilhete({ stripeSessionId | stripePaymentIntentId, motivo })` tira o acesso e tira o bilhete do repasse. Se a resposta for "tira o acesso sozinho": ligar essa função ao evento `charge.refunded` em `routes/payment.js` (o `metadata` da sessão já vai também no pagamento, para achar o bilhete), e habilitar o evento no painel do Stripe (lição do `invoice.paid`, `REGRESSOES.md` de 22/10/2026; ajustar `tests/backend/webhookEventosStripe.test.js`). Se for caso a caso: o admin estorna no painel do Stripe e alguém chama a função à mão (hoje não há botão no admin para isso; é meio dia a mais se o cliente quiser).
3. **C5, texto dos Termos de Uso:** só há um marcador, `TODO(fase7-C5)` em `components/LegalPolicy.tsx`, com os pontos que a cláusula precisa cobrir. O texto jurídico é do cliente e depende da resposta do estorno.

## Decisões que tomei sem o plano cobrir (confirmar com o Fellipe)

- **Autor e episódio no ar.** O autor envia legenda e capa por idioma só em obra e capítulo em rascunho não enviado (a mesma guarda do envio da pasta). Em obra ou capítulo já publicado, só o admin troca (o autor recebe 403 com a mensagem "peça ao moderador"). Não liguei isso ao fluxo de edição com aprovação da frente A (item 7); se o cliente quiser que o autor adicione legenda em capítulo no ar com aprovação, é trabalho a mais.
- **Quem já assina não compra bilhete** (409 "Sua assinatura já dá acesso"), para ninguém pagar duas vezes.
- **Preço do bilhete:** limite de R$ 1 a R$ 500 por obra (constantes em `bilheteService.js`).
- **Regra "de um terço à metade dos capítulos livres"** (NUVEM.md, seção 5, item 5 do Bilhete) NÃO foi imposta pelo sistema. O bilhete exige só que a obra tenha algo pago. Se o cliente quer que o painel recuse preço quando a obra tem menos de um terço de capítulos livres, é uma conta no `validarEdicaoDaObra`.
- **Tela da Conta com "meus bilhetes" e o aviso dos 15 dias na tela** não foram feitas: o aviso sai por e-mail e a API `GET /api/bilhete/me` está pronta. A proposta fala em "aviso 15 dias antes", sem dizer o canal.
- **Tela cheia automática só em aparelho de toque**, como o leitor de quadrinhos. No computador não muda nada (o navegador mostraria o aviso "pressione Esc"). Se o cliente espera tela cheia também no computador, é uma linha, mas é uma mudança de comportamento.
- Textos novos da interface do leitor nos 4 idiomas; as janelas do admin e de legenda e capa seguem em português, como o resto do painel (no Meu Estúdio só o rótulo do botão tem os 4 idiomas).

## Riscos

- **CORS do CDN das legendas:** contornado de propósito (o player lê o texto pela API e entrega ao `<track>` como Blob), mas o texto passa pelo servidor da Lorflux a cada abertura de episódio com legenda (arquivo de poucos KB, `Cache-Control: private, max-age=300`).
- **Legenda em aparelho real:** `textTracks` não existe no ambiente de teste. A seleção do `<track>` e o desenho da legenda sobre o vídeo só se confere no navegador (lista abaixo).
- **Tela cheia na TWA instalada:** o hook foi provado em simulador de API; se a barra do sistema some de fato e se o "voltar" fecha em um toque só se confere no aparelho (já era a ressalva do leitor de quadrinhos).
- **Webhook do Stripe da produção:** o bilhete usa `checkout.session.completed`, que já está habilitado no endpoint (é o evento do Premium e do Super Reader). Nenhum evento novo foi necessário. Conferir com `node scripts/verificarWebhookStripe.js` na VPS antes do deploy, como de costume.
- **Dados de produção:** os campos novos são opcionais e têm padrão; obras e episódios existentes não precisam de migração. O índice novo é só da coleção nova `bilhetecinemas`.
- **Aviso de 15 dias depende do e-mail (SMTP) da VPS.** Se o envio falhar para todos, a varredura tenta de novo na próxima rodada; se falhar só para alguns, não repete (quem falhou não recebe).
- **Mescla:** B antes de C. O arquivo `components/Admin/AdminDashboard.tsx` é grande e foi tocado nas duas frentes (blocos diferentes).

## O que testar no navegador (nenhuma destas conferências foi feita, só o que os testes automáticos cobrem)

Com o site rodando local e o Stripe em modo teste (cartão 4242 4242 4242 4242, chave de teste só no `.env` local):

1. **Legenda (admin):** Gerenciar Conteúdo, obra de V-Show ou Anicom, episódio com vídeo, botão de idiomas. Enviar um `.srt` em PT e um `.vtt` em EN. Trocar um deles e conferir que o antigo some do Bunny. Tentar um `.png` renomeado para `.srt` (deve recusar).
2. **Legenda (leitor):** abrir o episódio com a interface em PT (a legenda PT já vem ligada), trocar para English, Sem legenda. Mudar a interface para Español e reabrir (sem legenda em ES: começa sem). Ver a legenda desenhada sobre o vídeo, no celular também.
3. **Legenda (autor):** Meu Estúdio, capítulo em rascunho: enviar legenda. Capítulo no ar ou enviado para aprovação: deve recusar com a mensagem.
4. **Capa por idioma:** enviar uma capa EN da obra e do episódio; trocar a interface para English e ver a capa nova nas abas e no detalhe; voltar para PT e ver a original. Remover a capa EN e conferir que volta a original.
5. **Tela cheia no celular (TWA ou Chrome):** tocar para assistir um vídeo (com e sem anúncio): entra em tela cheia, hora e bateria somem. Negar/recusar: um toque no vídeo tenta de novo. Botão voltar: fecha o player de uma vez. Trocar de app e voltar: não fecha. No computador: nada muda e o botão de tela cheia do player continua.
6. **Bilhete, painel:** editar uma obra de teste: marcar fechada, preço 6,50, salvar. Tentar preço sem marcar fechada (mensagem). Marcar Original e tentar uma data de saída (mensagem). Voltar a Original e conferir o selo nas listas e no detalhe das 3 abas.
7. **Bilhete, compra:** com uma conta sem assinatura, abrir capítulo pago da obra de teste: aparece "Comprar o bilhete desta obra · R$6,50" ao lado de "Quero assinar". Comprar com o cartão de teste; voltar ao site (cartão "Bilhete confirmado"); o capítulo abre. Outra conta continua sem acesso.
8. **Bilhete, catálogo:** despublicar a obra (a conta do comprador perde o acesso), republicar (volta).
9. **Aviso de 15 dias:** na obra de teste, data de saída em 10 dias, rodar `node -e "require('./services/bilheteService').avisarSaidasProximas().then(console.log)"` com o SMTP de teste (ou o Mailpit) e conferir o e-mail do comprador e que a segunda rodada não repete.
10. **Repasse:** Royalties, período atual: bloco "Bilhete de Cinema" com 80% ao autor, e o CSV com o bloco novo.
11. **Conta:** exportar os dados (traz os bilhetes) e excluir a conta de teste (o bilhete continua no relatório, sem nome).

## Números da suíte (`npm run test:all`, suíte inteira, `npm ci --legacy-peer-deps`)

| Ponto | Frontend | Backend |
|---|---|---|
| main em ddcc0e6 (ponto de partida, ESTADO.md) | 823 | 1490 |
| `feat/fase7-b-video` (1a02399) | 77 arquivos, 849 testes | 57 arquivos, 1512 testes (1 todo) |
| `feat/fase7-c-bilhete` (fim) | 78 arquivos, 860 testes | 58 arquivos, 1547 testes (1 todo) |

Todos passando nos dois branches. Testes novos: B `tests/backend/midiaPorIdioma.test.js`, `tests/frontend/legendasNoPlayer.test.tsx`, `tests/frontend/midiaPorIdioma.test.tsx`; C `tests/backend/bilheteCinema.test.js`, `tests/frontend/bilheteCinema.test.tsx`. Prova de que o teste da entrega pega a falha: com a linha do bilhete em `utils/autorizacaoConteudo.js` desligada, 4 testes de C falham (feito no próprio worktree, restaurado em seguida). Na primeira rodada completa de C o texto novo do painel de royalties colidiu com um teste antigo do Super Reader (`royaltiesPanel.superReader.test.tsx`); o texto foi reescrito, o teste antigo não foi mexido.
