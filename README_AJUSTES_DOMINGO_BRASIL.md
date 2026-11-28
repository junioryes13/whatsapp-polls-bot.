# Ajustes adicionados

## Resumo semanal x ranking de domingo

Quando o bot apurar jogos durante a janela do resumo semanal, ele não envia o ranking automático após a apuração.

Janela considerada:

- Domingo a partir das 18:00
- Segunda até 11:59

Isso evita duplicar mensagem, já que o resumo semanal será enviado após o último jogo de domingo ou após o jogo da madrugada de segunda até 04:00.

## Mensagem especial quando tiver Brasil

Durante a sincronização das 11h (`syncTodayMatchesAndSendList`), se algum jogo do dia tiver Brasil/Brazil, o bot envia também:

```txt
HOJE TEM BRASIL CARALHO 🇧🇷🇧🇷🇧🇷🇧🇷🇧🇷🇧🇷🇧🇷🇧🇷🇧🇷⚽️⚽️⚽️⚽️🎊🎊🎊🎊🎊🎉🎉🎉🎉
```

A detecção funciona com `Brasil` e `Brazil`, considerando mandante ou visitante.
