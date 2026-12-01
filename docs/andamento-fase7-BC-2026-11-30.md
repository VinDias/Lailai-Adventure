# Andamento da Fase 7, frentes B e C (30/11/2026)

Escopo CONTRATADO na 99 em 30/11 às 19:43 (projeto 802095, pagamento garantido): B + C + tela cheia automática + estorno automático, R$ 1.600 (B R$ 800, C R$ 650, tela cheia R$ 70, estorno R$ 80), 20 dias úteis. Este trabalho foi feito SÓ no código local. Primeiro o que não dependia das respostas do cliente (B1, B2, tela cheia, C1 a C4, C6); depois, com as respostas do Vin de 30/11 18:08-18:13, o B3 (anúncios), o estorno automático e o C5 (Termos), descritos em "Segunda rodada" abaixo. Nada foi publicado, nada foi enviado ao cliente, nada tocou a VPS, o Stripe real, a Play ou o banco de produção.

## Onde está o código

| Branch | Base | Commit | O que tem |
|---|---|---|---|
| `feat/fase7-b-video` | `origin/main` (ddcc0e6) | `1a02399`, `a7bf3af`, `3f2b054` | B1 legendas, B2 capas por idioma, tela cheia automática; `a7bf3af` = conserto da legenda cortada (achado no E2E de 30/11); `3f2b054` = B3 anúncios e AdSense no repasse |
| `feat/fase7-c-bilhete` | `feat/fase7-b-video` (3f2b054) | ver `git log` e a seção de hashes no fim | C1 a C4, C6, estorno automático e C5; REBASEADO sobre o B3 em 30/11 (os hashes de C mudaram de novo) |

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

## Segunda rodada (30/11, depois do aceite): B3, estorno automático, C5

Respostas do Vin: AdSense ainda NÃO aprovado (espaço pronto para receber o ID por configuração); ordem Google primeiro e promoção da Lorflux depois; receita do AdSense no repasse, 60% autor e 40% Lorflux, em quadrinhos, novelas verticais e animações; estorno do bilhete AUTOMÁTICO pelo webhook do Stripe.

### B3, anúncios (commit `3f2b054`, branch B)

- **Cadastro separado.** `Ad.tipo`: `terceiro` (padrão; anunciante paga) ou `promocao` (divulgação das produções da Lorflux). Anúncio antigo, sem o campo, vale como terceiro. No painel (Anúncios) a lista vem em duas seções e o formulário tem o seletor "Tipo". API valida o tipo (400 se inválido).
- **Relatório separado.** `GET /api/admin/ads/relatorio?period=YYYY-MM` (admin): impressões, cliques e CTR do mês por anúncio, em `terceiros` e `promocao`, lido do log de eventos (sem os marcados como fraude). Aparece embaixo da lista de anúncios (`components/Admin/AdsReport.tsx`).
- **Ordem de veiculação: Google, terceiros, promoção da Lorflux.** O espaço do Google (`components/Ads.tsx`) só aparece com ID do bloco configurado E consentimento de cookies (LGPD); sem eles entra o anúncio próprio, e `utils/escolherAnuncio.ts` sorteia primeiro entre os de terceiros e só cai na promoção se não houver terceiro ativo. O anúncio em tela cheia antes do vídeo (`AdComponent`) usa a mesma escolha (o Google não serve esse formato).
- **ID do AdSense por configuração.** Já existia em Configurações do painel (`adsense_client_id`, `adsense_slot_id`). Novo: o servidor só aceita o formato do Google (`ca-pub-` + dígitos; bloco só dígitos) ou vazio, porque o valor vira atributo de HTML e parte da URL do script. Vazio = AdSense desligado e o espaço do Google não aparece.
- **Receita do AdSense no repasse.** O admin informa o valor do mês em reais no painel Royalties (bloco "Google AdSense", `PUT /api/admin/royalties/adsense`, guardado em centavos inteiros, modelo `AdsenseReceita`, um registro por mês; informar de novo corrige). O relatório calcula 60% para os autores e 40% para a Lorflux (`Setting adsense_author_share`, padrão 0,6) e entra no relatório de royalties e no CSV como bloco próprio, fora do pool e do fechamento, como o Super Reader.
- **Promoção da Lorflux sai da conta do CPM.** Impressão de promoção da Lorflux não gera receita, então deixou de contar nas "impressões válidas" do pool sugerido (`adImpressions`). Impressão sem `adId` ou de terceiros conta como antes.

**DECISÃO sobre o rateio entre autores (a proposta não dizia):** a receita do AdSense é do site inteiro, não de uma obra. Usei a MESMA base do pool mensal atual: a parte dos autores (60%) é dividida entre os canais na proporção dos pontos (views/leituras válidas) do mês. Em centavos, pelo método do maior resto, então a soma dos canais bate exatamente com os 60%. Mês sem nenhum ponto: o valor dos autores aparece como "não rateado" no painel. A divisão 60/40 vale para quadrinhos, novelas verticais e animações juntos (os pontos já somam os três tipos). Se o Vin quiser rateio por tipo de conteúdo ou por impressões do AdSense, é mudança pequena, mas ele precisa dizer. A receita do AdSense NÃO entra no snapshot de fechamento do período (`RoyaltyPeriod`), porque o Google fecha o valor do mês depois; o valor pode ser informado ou corrigido a qualquer hora. A tela do ilustrador (portal) NÃO mostra o AdSense; só o relatório do admin e o CSV.

### Estorno automático (frente C)

- `charge.refunded` no webhook (`routes/payment.js`), com a mesma assinatura conferida do resto, chama `bilheteService.revogarPorEstorno(charge)`: acha o bilhete pelo `payment_intent`, e se o estorno for TOTAL (`refunded` ou `amount_refunded >= amount`) marca `status: 'revogado'`. O acesso cai na hora (a porta de autorização só aceita bilhete ativo) e o bilhete sai do repasse.
- **Idempotente:** reenvio do mesmo evento, ou outro evento do mesmo pagamento, não reescreve nada (motivo e data ficam os do primeiro).
- **Estorno parcial NÃO tira o acesso** (decisão minha: devolver parte é gesto comercial). Se o Vin quiser que qualquer estorno bloqueie, é trocar uma condição; avisar.
- Cobrança que não é de bilhete (Premium, Super Reader) é ignorada com 200.
- Se o estorno chegar ANTES de o bilhete ser gravado (a cobrança tem `metadata.tipo = bilhete_cinema` mas ainda não existe o registro), o webhook responde 500 de propósito: o Stripe reenvia e na volta revoga; senão o bilhete nasceria ativo já estornado.
- **Reverter o repasse:** o bilhete revogado sai da soma do mês da compra. O relatório ganhou `bilhete.estornos` (estornos feitos NO mês, e quantos são de compra de mês anterior, com o valor do autor), na tela e no CSV, para o admin saber que o repasse de um mês já fechado ou pago precisa de desconto.
- **Falta habilitar o evento `charge.refunded` no endpoint de webhook do Stripe** (lição do `invoice.paid`, REGRESSOES.md 22/10/2026). `charge.refunded` entrou em `EVENTOS_ESPERADOS` (`scripts/verificarWebhookStripe.js`); depois de habilitar, rodar `node scripts/verificarWebhookStripe.js` na VPS. Eventos `refund.created`/`charge.refund.updated` não são necessários: `charge.refunded` já traz o estado completo da cobrança. Estorno por contestação (chargeback) não está no escopo e NÃO bloqueia o acesso.
- Testes: `tests/backend/bilheteCinema.test.js` bloco C7 (webhook assinado de teste: bloqueio, reenvio, assinatura inválida, parcial, parciais que somam o total, só a compra estornada, cobrança alheia, estorno antes do bilhete, relatório, mês anterior) e `tests/backend/webhookEventosStripe.test.js`. Sem o handler, 7 testes do C7 e 2 do evento declarado falham (feito numa cópia do arquivo, restaurado em seguida).

### C5, Termos de Uso

Cláusula "6. Bilhete de Cinema" em `components/LegalPolicy.tsx` (numeração seguinte: 7 Encerramento, 8 Contato; data da última atualização 30/11/2026): compra avulsa só de obra fechada, no site, pagamento único; acesso enquanto a obra estiver no catálogo (não é compra definitiva); aviso de 15 dias por e-mail para obra licenciada; Lorflux Original não sai; desistência em 7 dias corridos da data do pagamento, por e-mail a contato@lorflux.com, com estorno pelo mesmo meio e bloqueio automático do acesso; depois de 7 dias sem devolução. **O texto jurídico deve ser revisado pelo Vin antes de ir ao ar** (o e-mail de contato e o "mesmo que já tenha lido" são escolhas minhas). Teste: `tests/frontend/legalPolicy.test.tsx`.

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
- **Webhook do Stripe da produção:** o bilhete usa `checkout.session.completed`, que já está habilitado no endpoint (é o evento do Premium e do Super Reader). O estorno automático precisa de um evento NOVO, `charge.refunded`, habilitado no endpoint (ver Segunda rodada). Conferir com `node scripts/verificarWebhookStripe.js` na VPS antes do deploy, como de costume.
- **Dados de produção:** os campos novos são opcionais e têm padrão; obras e episódios existentes não precisam de migração. O índice novo é só da coleção nova `bilhetecinemas`.
- **Aviso de 15 dias depende do e-mail (SMTP) da VPS.** Se o envio falhar para todos, a varredura tenta de novo na próxima rodada; se falhar só para alguns, não repete (quem falhou não recebe).
- **Mescla:** B antes de C. O arquivo `components/Admin/AdminDashboard.tsx` é grande e foi tocado nas duas frentes (blocos diferentes).

## Conferências no navegador (30/11/2026, `scripts/e2eFase7BC.cjs`)

Ambiente 100% local: MongoDB em memória, servidor da Lorflux em NODE_ENV=test, Bunny falso (CDN local sem CORS), Stripe FALSO (sessão simulada; webhook assinado de verdade com segredo de teste), e-mail capturado, Chromium do Playwright com o BUILD de produção (`E2E_DIST=<pasta do vite build>`; no Vite em modo dev o `React.StrictMode` monta o efeito duas vezes e a tela cheia, que depende de um toque, falha só lá). Celular = emulação Pixel 7 (toque, 412x839, escala 2,6). Prints em `docs/e2e-fase7-BC-2026-11-30/` (fora do git). Rodar: `VITE_API_URL=http://localhost:3456/api npx vite build --outDir /tmp/dist && E2E_DIST=/tmp/dist node scripts/e2eFase7BC.cjs <saída>`.

| # | Conferência | Resultado |
|---|---|---|
| 1 | Legenda, admin | PASSOU. .srt (com BOM e CRLF) e .vtt enviados pela tela; viram WebVTT limpo; troca apaga o arquivo antigo do Bunny; .png renomeado para .srt recusado ("não é uma legenda de texto") sem tocar na legenda anterior. |
| 2 | Legenda, leitor (desktop e celular) | PASSOU, depois do DEFEITO 1. PT já vem ligada com a interface em PT; troca para English, 中文 e Sem legenda; interface em English liga EN; em Español (sem legenda ES) começa sem; texto da legenda ativo no tempo certo; legenda de episódio pago sem login: 403. |
| 3 | Legenda, autor | PASSOU. Rascunho: envia pelo Meu Estúdio. No ar ou em análise: o botão nem aparece e o servidor recusa com 403 "peça ao moderador"; se o capítulo for enviado com a janela aberta, a mensagem aparece na janela. |
| 4 | Capa por idioma | PASSOU. EN da obra e do episódio aparecem na lista (V-SHOW) e no detalhe com a interface em English; em PT vale a original; remover devolve a original e apaga do Bunny. |
| 5 | Tela cheia | PASSOU (celular emulado). Entra ao abrir (sem e com anúncio, e segue depois do anúncio); recusa do navegador não quebra e o 1º toque tenta de novo; trocar de app e voltar não fecha; "voltar" (saída da tela cheia com a página visível) fecha o player de uma vez; fechar pelo X sai da tela cheia. Computador: não entra sozinho e o botão do player continua. |
| 6 | Bilhete, painel | PASSOU. Preço sem "fechada": recusado com mensagem; fechada + 6,50 salva e volta como 6,50; Original: o campo de data some, o servidor recusa Original + data; selo "Lorflux Original" na lista e no detalhe das 3 abas. |
| 7 | Bilhete, compra | PASSOU. Convite "Comprar o bilhete desta obra · R$6,50" ao lado de "Quero assinar"; sessão payment/BRL/650 com o usuário do token; criar a sessão não grava; webhook com assinatura errada 400, sessão não paga nada, assinado grava, reenvio não duplica (520 autor + 130 plataforma); cartão "Bilhete confirmado"; capítulo abre para o comprador, outra conta segue com o convite; assinante recebe 409. |
| 8 | Catálogo | PASSOU. Despublicar corta o acesso (API 404 e nenhum vídeo na tela); republicar devolve, sem mexer no bilhete. |
| 9 | Aviso de 15 dias | PASSOU. 1 e-mail ao comprador com título e data; 2ª rodada não repete; 40 dias não avisa; Original nunca; data nova reabre o aviso; `GET /api/bilhete/me` traz `avisoDeSaida`. |
| 10 | Repasse | PASSOU. Bloco "Bilhete de Cinema" com autor R$ 5,20 e plataforma R$ 1,30 por canal; CSV traz `Canal E2E;1;5.20;1.30`. |
| 11 | Conta | PASSOU. A exportação traz o bilhete; excluir a conta anonimiza (`userId` nulo), o repasse continua no relatório e o bilhete anônimo não libera ninguém. |

**DEFEITO 1 (achado no passo 2, consertado no B): legenda cortada e enorme.** O `<video>` ocupa a tela inteira e o Chromium desenhava a legenda na borda de baixo, em letra proporcional à tela (enorme no celular), cortada pela borda e atrás da barra de controles. Conserto: classe `player-video` no `<video>` com folga embaixo (`6.5rem` + área segura) e `::cue` com letra fixa de 18 px (`src/index.css`). Teste: `tests/frontend/legendaNoPlayerCss.test.ts` (o jsdom não desenha legenda; o teste guarda a causa: classe no vídeo, folga e tamanho de letra; falha na versão sem o conserto, provado numa cópia). Com os controles visíveis a legenda ainda fica sobre o degradê do título; com o vídeo tocando os controles somem em 3 s e ela fica limpa.

Repetido em 30/11 à noite sobre o código rebaseado (B3, estorno e C5 incluídos; build de produção novo): as 11 conferências passaram de novo (inclui compra, repasse e CSV do bilhete). O B3 e o estorno só têm teste automatizado (backend e componentes); não foram conferidos em navegador (o script não cobre anúncios, AdSense nem o estorno).

Observações (sem alteração): (a) o `FormField` do painel do admin não liga o `<label>` ao campo (acessibilidade, já era assim); (b) em modo dev (Vite) o `StrictMode` atrapalha a tela cheia, só lá.

## Só se confere no aparelho real

- Tela cheia na TWA instalada: se a barra de status e a de navegação somem de fato, o aviso do Chrome ao entrar e o botão "voltar" do Android em um toque só (o E2E simula a saída da tela cheia; o `pointer: coarse` do Pixel 7 emulado é verdadeiro).
- Legenda no aparelho: tamanho e posição em telas e fontes reais (a 18 px e a folga de 6,5 rem foram vistas só em 412x839 e 1280x800), legenda em 中文 com a fonte do aparelho, e iPhone (sem tela cheia de página, a legenda nativa do Safari é outra).
- Compra real no Stripe em modo teste (cartão 4242) com o webhook do endpoint de verdade: aqui o Stripe e o webhook foram simulados; o evento é o `checkout.session.completed`, já habilitado.
- E-mail do aviso de 15 dias pelo SMTP real da VPS (caixa de entrada, spam).
- CDN real do Bunny: o E2E usou um CDN local; a regra https do host (`caminhoDaUrl`) foi ajustada só no teste local.

## Números da suíte (`npm run test:all`, suíte inteira, `npm ci --legacy-peer-deps`)

| Ponto | Frontend | Backend |
|---|---|---|
| main em ddcc0e6 (ponto de partida, ESTADO.md) | 823 | 1490 |
| `feat/fase7-b-video` (a7bf3af, com o teste da legenda) | 78 arquivos, 852 testes | 57 arquivos, 1512 testes (1 todo) |
| `feat/fase7-c-bilhete` (fim da primeira rodada, depois do E2E) | 79 arquivos, 863 testes | 58 arquivos, 1547 testes (1 todo) |
| `feat/fase7-b-video` com B3 (`3f2b054`) | 79 arquivos, 861 testes | 58 arquivos, 1526 testes (1 todo) |
| `feat/fase7-c-bilhete` com estorno e C5 (`5abdba5`, sobre o B3) | 81 arquivos, 879 testes | 59 arquivos, 1572 testes (1 todo) |

Todos passando nos dois branches (segunda rodada: `tsc --noEmit` limpo). Testes novos da segunda rodada: B `tests/backend/anunciosB3.test.js` (14) e `tests/frontend/anunciosB3.test.tsx` (9); C blocos C7 em `tests/backend/bilheteCinema.test.js`, `tests/frontend/bilheteEstornos.test.tsx`, cláusula em `tests/frontend/legalPolicy.test.tsx`. Prova de que os testes pegam a falha (cópia restaurada em seguida): sem a ordem terceiros-antes-da-promoção, sem a exclusão da promoção do CPM e sem a validação do ID do AdSense, 3 testes do B3 falham. Primeira rodada, testes novos: B `tests/backend/midiaPorIdioma.test.js`, `tests/frontend/legendasNoPlayer.test.tsx`, `tests/frontend/midiaPorIdioma.test.tsx`; C `tests/backend/bilheteCinema.test.js`, `tests/frontend/bilheteCinema.test.tsx`. Prova de que o teste da entrega pega a falha: com a linha do bilhete em `utils/autorizacaoConteudo.js` desligada, 4 testes de C falham (feito no próprio worktree, restaurado em seguida). Na primeira rodada completa de C o texto novo do painel de royalties colidiu com um teste antigo do Super Reader (`royaltiesPanel.superReader.test.tsx`); o texto foi reescrito, o teste antigo não foi mexido.
