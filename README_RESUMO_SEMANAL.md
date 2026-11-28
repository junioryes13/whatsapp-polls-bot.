# Atualização: Resumo semanal

Funcionalidades adicionadas:

- Envio automático do resumo semanal no domingo à noite ou na segunda de manhã.
- O resumo só é enviado quando não houver jogo/enquete pendente na semana.
- Jogos de madrugada da segunda-feira até 04:00 contam para a semana anterior.
- Mostra:
  - quem mais pontuou na semana;
  - quem mais acertou resultado simples/enquete;
  - quem mais acertou placar exato;
  - quem menos pontuou;
  - ajustes manuais considerados.
- Comando manual: `!resumosemana`.
- Ranking geral atualizado:
  - 1º: 🥇
  - 2º: 🥈
  - 3º: 🥉
  - 4º: 🥤
  - último: 💀
- Inclui ajuste semanal de +1 ponto para `LiiZicaBet`, sem somar novamente no ranking geral, pois o ponto já foi adicionado manualmente.

Após subir a versão, execute:

```bash
npm install --omit=dev --no-audit --no-fund
npm run db:migrate
pm2 restart whatsapp-polls-bot
pm2 logs whatsapp-polls-bot
```

Teste no grupo:

```txt
!resumosemana
!pontos
```
