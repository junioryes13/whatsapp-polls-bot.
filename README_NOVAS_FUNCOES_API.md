# Novas funções implementadas

## Comandos adicionados/melhorados

- `!jogos`: agora separa jogos finalizados, em andamento e próximos.
- `!grupo C`: consulta a classificação do grupo pela football-data.org.
- `!brasil`: mostra próximo jogo do Brasil e último resultado encontrado.
- `!artilheiros`: consulta a artilharia da Copa pela football-data.org.
- `!cristal`: explica a bola de cristal.
- `!campeão Brasil`: palpite de campeão (+3 pontos se acertar).
- `!vice França`: palpite de vice-campeão (+2 pontos se acertar).
- `!artilheiro Mbappé`: palpite de artilheiro (+2 pontos se acertar).
- `!campeões`: mostra escolhas da bola de cristal, incluindo campeão, vice e artilheiro.

## Comandos admin adicionados

- `!apuracampeão Brasil`: apura campeão (+3).
- `!apuravice França`: apura vice (+2).
- `!apuraartilheiro Mbappé`: apura artilheiro (+2).

## Automação adicionada

- Quando um jogo começa, o bot envia somente:

```txt
🔴 Jogo começou!
```

## Banco de dados

A migration adiciona colunas à tabela `crystal_ball_predictions` para vice e artilheiro, além de `started_notification_sent_at` em `matches` para não repetir aviso de início.

Após subir a versão, rode:

```bash
npm run db:migrate
pm2 restart whatsapp-polls-bot
```
