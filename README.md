# WhatsApp Polls Bot

Bot para criar enquetes de palpites dos jogos do dia no WhatsApp e pontuar quem acertou.

Stack:

- WhatsApp: WAHA
- Backend: Node.js + Express
- Banco: PostgreSQL
- Scheduler: node-cron
- Jogos: football-data.org

## Como rodar

```bash
npm install
docker compose up -d postgres waha
npm run db:migrate
npm run dev
```

Depois abra o WAHA em:

```txt
http://localhost:3001/dashboard
```

Use o login e senha configurados no `.env`:

```txt
WAHA_DASHBOARD_USERNAME
WAHA_DASHBOARD_PASSWORD
```

## Pontos importantes do `.env`

- `DATABASE_URL`: usa `localhost:5433` para não conflitar com PostgreSQL local em `5432`.
- `WAHA_BASE_URL`: deve ficar `http://localhost:3001`, pois o backend acessa o WAHA pela porta publicada no host.
- `WHATSAPP_HOOK_URL`: deve ficar `http://host.docker.internal:3000/webhooks/waha`, pois o WAHA está dentro do Docker e precisa chamar o backend rodando no host.
- `WAHA_API_KEY`: precisa ser a mesma chave gerada pelo `init-waha`, porque o backend envia essa chave nas chamadas para o WAHA.
- `FOOTBALL_DATA_TOKEN`: coloque seu token da football-data.org.

## Configuração do grupo, competição e administrador

Antes de iniciar o bot, copie `.env.example` para `.env` e preencha estas variáveis. Nunca envie o arquivo `.env` ao GitHub: ele pode conter tokens e identificadores privados.

```env
# Credenciais locais do PostgreSQL. Não use valores padrão em servidores.
POSTGRES_DB=whatsapp_polls_bot
POSTGRES_USER=whatsapp_polls
POSTGRES_PASSWORD=troque_por_uma_senha_longa_e_unica
DATABASE_URL=postgres://whatsapp_polls:troque_por_uma_senha_longa_e_unica@localhost:5433/whatsapp_polls_bot

# Grupo/conversa em que o bot vai ler comandos, criar enquetes e enviar mensagens.
WAHA_CHAT_ID=SEU_ID_DO_GRUPO@g.us

# Competições consultadas para jogos e enquetes. Use códigos da football-data.org,
# separados por vírgula (por exemplo: WC, PL ou BSA), e não o nome da competição.
FOOTBALL_COMPETITIONS=WC,PL

# Competição principal usada pelos comandos !grupo e !artilheiros.
# Se não for definida, o bot usa a primeira de FOOTBALL_COMPETITIONS.
FOOTBALL_PRIMARY_COMPETITION=WC

# Pessoa autorizada a usar comandos restritos do bot.
# Prefira o ID exato recebido pelo webhook; o número é uma alternativa.
ADMIN_WHATSAPP_ID=SEU_ID_DE_AUTOR_DO_WHATSAPP
ADMIN_WHATSAPP_NUMBER=5511999999999

# Opcional: deixe desativado se não quiser esse recurso.
WATER_REMINDER_ENABLED=false
WATER_REMINDER_TARGET_TEXT=
```

### Como preencher cada valor

- `WAHA_CHAT_ID` é obrigatório. É o identificador do grupo retornado pelo WAHA, normalmente terminado em `@g.us`. O bot ignora mensagens de qualquer outro chat.
- `FOOTBALL_COMPETITIONS` aceita um ou mais **códigos** da football-data.org separados por vírgula. Exemplo: `WC,PL,BSA`. Deixe vazio somente se quiser consultar todas as competições permitidas pelo seu plano na API.
- `FOOTBALL_PRIMARY_COMPETITION` seleciona uma das competições acima para `!grupo` e `!artilheiros`. É importante definir uma competição que tenha classificação/artilharia disponível na API.
- `ADMIN_WHATSAPP_ID` é a opção recomendada: use o mesmo identificador exibido pelo WAHA no campo `author` ou `participant` do evento de mensagem. Ele pode terminar em `@c.us` ou `@lid`.
- `ADMIN_WHATSAPP_NUMBER` é opcional e deve conter apenas dígitos, com DDI e DDD. Configure ao menos uma das duas variáveis de administrador; sem isso, comandos administrativos ficam bloqueados.
- `WATER_REMINDER_ENABLED` começa como `false`. Se ativá-lo, preencha `WATER_REMINDER_TARGET_TEXT` com a menção ou texto que deverá receber o lembrete.

Os comandos administrativos, como `!sincronizar`, `!reapurar` e ajustes de pontos, só são aceitos do administrador configurado.

Os comandos `!grupo C` e `!artilheiros` consultam a competição definida em `FOOTBALL_PRIMARY_COMPETITION`; a busca de jogos, a criação de enquetes e `!jogos` usam todas as competições listadas em `FOOTBALL_COMPETITIONS`.

## Segurança do Docker

O Docker Compose lê as credenciais do PostgreSQL no `.env`; o arquivo de exemplo contém somente marcadores. As portas do PostgreSQL (`5433`) e do WAHA (`3001`) são vinculadas a `127.0.0.1`, portanto só podem ser acessadas pela própria máquina. Não remova esse prefixo ao publicar o projeto em um servidor; prefira uma rede interna, proxy reverso e senhas fortes.

## Endpoints manuais

```http
POST /jobs/create-today-polls
POST /jobs/score-finished
GET /ranking
GET /health
```

## Webhook do WAHA

O webhook principal é:

```http
POST /webhooks/waha
```

O bot espera eventos:

```txt
poll.vote,poll.vote.failed
```

## Regra de pontuação

- Acertou o resultado simples: +1 ponto
- Resultado simples = mandante vence, empate ou visitante vence

## Enviar mensagem manual para o grupo configurado

O destino da mensagem é o chat definido em `WAHA_CHAT_ID` no seu `.env`.

Com o backend rodando, envie uma mensagem manual assim:

```powershell
Invoke-RestMethod -Method POST -Uri "http://localhost:3000/messages/send" -ContentType "application/json" -Body '{"text":"Teste enviado pelo bot"}'
```

Ou com `curl`:

```bash
curl -X POST http://localhost:3000/messages/send \
  -H "Content-Type: application/json" \
  -d '{"text":"Teste enviado pelo bot"}'
```

## Persistência da sessão do WAHA

A sessão do WAHA fica salva em:

```txt
.waha/sessions
```

Não apague essa pasta e evite rodar `docker compose down -v`, porque isso remove volumes/dados persistidos.

## Teste de enquete com bloqueio por horário do jogo

Agora existe um fluxo próprio para validar enquetes antes de integrar com jogos reais.

Criar uma enquete de teste no grupo configurado em `WAHA_CHAT_ID`:

```powershell
Invoke-RestMethod -Method POST -Uri "http://localhost:3000/polls/test" -ContentType "application/json" -Body '{"homeTeam":"Time A","awayTeam":"Time B","startsInMinutes":60}'
```

Ou com `curl`:

```bash
curl -X POST http://localhost:3000/polls/test \
  -H "Content-Type: application/json" \
  -d '{"homeTeam":"Time A","awayTeam":"Time B","startsInMinutes":60}'
```

A resposta trará o `pollId`. Para consultar os votos salvos:

```txt
GET /polls/{pollId}/votes
```

Exemplo:

```powershell
Invoke-RestMethod -Method GET -Uri "http://localhost:3000/polls/1/votes"
```

## Como os votos são salvos

Os participantes são dinâmicos: quando uma pessoa vota pela primeira vez, o bot cria ou atualiza o registro dela em `users_whatsapp` usando o identificador do WhatsApp enviado pelo WAHA.

A tabela `votes` tem uma regra de unicidade:

```sql
UNIQUE (poll_id, user_id)
```

Então vale a regra:

```txt
1 usuário + 1 enquete = 1 voto válido
```

Se a pessoa mudar o voto antes do início do jogo, o voto é atualizado. Se ela tentar votar ou alterar depois do horário de início do jogo, o voto é ignorado.

## Regra anti-roubo

O backend compara o horário do voto (`vote.timestamp` enviado pelo WAHA) com o horário de início do jogo (`matches.utc_date`).

```txt
vote.timestamp < matches.utc_date  => aceita ou atualiza voto
vote.timestamp >= matches.utc_date => ignora voto/alteração
```

Isso evita mudança de voto depois que o jogo começou, mesmo que a enquete continue visualmente aberta no WhatsApp.

## Novos comandos no grupo

### `!pontos`

Exibe o ranking completo de pontos diretamente no grupo configurado em `WAHA_CHAT_ID`.

Exemplo de resposta:

```txt
🏆 Ranking de pontos

🥇 Leonardo — 3 pontos
🥈 João — 1 ponto
```

### `!regras`

Mostra no grupo as regras do bolão e os comandos úteis.

### `!palpite`

Registra um palpite de placar exato para a enquete aberta. Se o placar final for exatamente igual ao palpite, o usuário recebe +1 ponto extra além do ponto do resultado simples, quando também acertar o vencedor/empate.

Exemplos:

```txt
!palpite 2x1
!palpite 0-0
!palpite 1 2x1
```

Quando houver mais de uma enquete aberta ao mesmo tempo, use o formato com número do jogo, por exemplo `!palpite 1 2x1`.

### `!teste`

Cria uma enquete de teste no grupo com esta regra:

- início do jogo: daqui 10 minutos;
- fim/apuração: daqui 12 minutos;
- votos aceitos somente antes do início do jogo;
- resultado correto do teste: `Time A vence`;
- o resultado fica registrado no banco de dados;
- enquetes de teste não somam pontos no ranking oficial;
- após a apuração, o bot envia o resultado e o ranking atualizado no grupo.

Essa apuração é feita pelo cron `scoreDueTestPolls`, que roda a cada minuto.

## Rotas manuais úteis

Criar enquete de teste customizada:

```powershell
Invoke-RestMethod -Method POST -Uri "http://localhost:3000/polls/test" -ContentType "application/json" -Body '{"homeTeam":"Time A","awayTeam":"Time B","startsInMinutes":10,"finishesInMinutes":12,"finalResult":"HOME"}'
```

Forçar apuração de testes que já chegaram ao horário final:

```powershell
Invoke-RestMethod -Method POST -Uri "http://localhost:3000/jobs/score-test"
```

Ver ranking pela API:

```powershell
Invoke-RestMethod -Method GET -Uri "http://localhost:3000/ranking"
```

## Comandos adicionados

### `!jogos`
Busca na football-data.org todos os jogos do dia nas competições configuradas em `FOOTBALL_COMPETITIONS` e também o primeiro jogo de amanhã. O bot responde no grupo configurado em `WAHA_CHAT_ID`.

Quando `FOOTBALL_COMPETITIONS` estiver preenchido, por exemplo `FOOTBALL_COMPETITIONS=WC`, o backend consulta por competição:

```txt
GET /v4/competitions/WC/matches?dateFrom=YYYY-MM-DD&dateTo=YYYY-MM-DD
```

Se houver mais de uma competição, por exemplo `WC,BSA,PL`, ele consulta cada competição separadamente, junta os jogos e remove duplicados pelo ID da partida. Se `FOOTBALL_COMPETITIONS` estiver vazio, ele usa o endpoint geral:

```txt
GET /v4/matches?dateFrom=YYYY-MM-DD&dateTo=YYYY-MM-DD
```

### `!nome Seu Nome`
Cadastra ou atualiza manualmente o nome que será exibido no ranking. Exemplo:

```txt
!nome Leonardo
```

O cadastro de participantes continua dinâmico: quando alguém envia mensagem no grupo ou vota em uma enquete, o bot salva o identificador do WhatsApp automaticamente. O comando `!nome` serve para deixar o ranking mais legível, especialmente em grupos com LID (`@lid`), onde o WhatsApp pode não entregar o telefone/nome completo no evento de voto.

## Ajuste de fuso no comando `!jogos`

A football-data.org filtra partidas por data UTC. Para o Brasil, jogos à noite podem cair no dia seguinte em UTC. Por isso o comando `!jogos` agora busca uma janela maior e filtra os jogos pelo fuso `America/Sao_Paulo`. Assim, um jogo que aparece como amanhã na API, mas ainda é hoje no Brasil, será exibido em "Hoje".

## Comando `!regras`

Envie no grupo:

```txt
!regras
```

O bot responde com as regras do bolão:

- as enquetes são criadas automaticamente 1 hora antes de cada jogo;
- cada enquete tem 3 opções: mandante, empate ou visitante;
- cada pessoa tem 1 voto válido por enquete;
- alterações só valem antes do jogo começar;
- após o início do jogo, votos novos e alterações são ignorados;
- a apuração começa 2 horas após o início do jogo;
- quem acertar o resultado simples ganha +1 ponto;
- quem mandar `!palpite` antes do jogo e acertar o placar exato ganha +1 ponto extra;
- o comando `!teste` serve apenas para validar o fluxo: o resultado é salvo no banco, mas não soma pontos no ranking oficial.

## Fluxo automático atual

Nesta versão, o bot trabalha em três etapas para economizar chamadas da football-data.org:

```txt
11:00 → busca, salva no PostgreSQL e envia no grupo a lista de jogos do dia
A cada 5 minutos → verifica no banco se algum jogo começa em até 1 hora e cria a enquete
A cada 10 minutos → verifica apenas jogos que começaram há pelo menos 2h e tenta pontuar se a API já marcou FINISHED
```

Variáveis de cron:

```env
SYNC_MATCHES_CRON=0 11 * * *
CREATE_DUE_POLLS_CRON=*/5 * * * *
SCORE_DUE_POLLS_CRON=*/10 * * * *
```

A criação das enquetes usa somente o banco local. A API externa só é chamada na sincronização das 11:00, que também envia a lista dos jogos no grupo, e nas apurações de jogos que já deveriam ter terminado.

Ao iniciar o backend, existe uma recuperação automática: o bot sincroniza os jogos do dia, cria enquetes que já estejam dentro da janela de 1 hora e tenta apurar pendências. Isso ajuda caso o processo tenha sido encerrado e iniciado novamente durante o dia.

## Endpoints manuais do novo fluxo

```http
POST /jobs/sync-today-matches
POST /jobs/create-due-polls
POST /jobs/score-due-real
```

Para testar a sincronização manualmente no PowerShell:

```powershell
Invoke-RestMethod -Method POST -Uri "http://localhost:3000/jobs/sync-today-matches" -ContentType "application/json" -Body '{}'
```

Para forçar a criação de enquetes que já estejam dentro da janela de 1 hora antes do jogo:

```powershell
Invoke-RestMethod -Method POST -Uri "http://localhost:3000/jobs/create-due-polls"
```

Para forçar a apuração de jogos que começaram há pelo menos 2h:

```powershell
Invoke-RestMethod -Method POST -Uri "http://localhost:3000/jobs/score-due-real"
```
