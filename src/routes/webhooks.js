import express from 'express';
import { awardCrystalBallChampion, awardCrystalBallTopScorer, awardCrystalBallVice, createQuickTestPoll, getCrystalBallHelpMessage, registerCrystalBallPrediction, registerCrystalBallTopScorerPrediction, registerCrystalBallVicePrediction, registerExactScorePrediction, registerQualificationPrediction, registerPollVote, sendBrazilInfoToChat, sendCrystalBallPredictionsToChat, sendGamesToChat, sendGroupStandingsToChat, sendRankingToChat, sendScorersToChat, sendWeeklySummaryToChat, sendDailySummaryToChat, sendCurrentVotesToChat, sendMyPointsToChat, sendMyPredictionsToChat, sendPrizesToChat, adjustUserPointsByCommand, upsertUserName, syncUpcomingMatches, createDueMatchPolls, sendWaterReminderToChat, resetAndRescorePollByCommand } from '../services/pollService.js';
import { env } from '../config/env.js';
import { sendText, forwardMessage } from '../services/wahaService.js';

export const webhooksRouter = express.Router();

function getMessageChatId(payload = {}) {
  return payload.from || payload.chatId || payload._data?.from?._serialized || payload._data?.from || null;
}

function getMessageText(payload = {}) {
  return payload.body || payload.text || payload._data?.body || '';
}

function isFromMe(payload = {}) {
  return payload.fromMe === true || payload._data?.id?.fromMe === true || payload.id?.fromMe === true;
}


function getMessageAuthorId(payload = {}) {
  return (
    payload.author ||
    payload.participant ||
    payload.sender?.id ||
    payload.sender?._serialized ||
    payload._data?.author?._serialized ||
    payload._data?.id?.participant?._serialized ||
    payload.from ||
    null
  );
}


function isAdminAuthor(authorId = '') {
  const value = String(authorId || '');
  const adminId = String(process.env.ADMIN_WHATSAPP_ID || '');
  const adminNumber = String(process.env.ADMIN_WHATSAPP_NUMBER || '');

  return Boolean(
    (adminId && value === adminId) ||
    (adminNumber && value.includes(adminNumber))
  );
}

function getMessageSenderName(payload = {}) {
  return (
    payload.notifyName ||
    payload.pushName ||
    payload.sender?.pushName ||
    payload.sender?.name ||
    payload._data?.notifyName ||
    null
  );
}

async function forwardInvalidPalpiteMessage() {
  if (!env.invalidPalpiteForward?.enabled) {
    return { skipped: true, reason: 'encaminhamento desativado' };
  }

  const messageId = env.invalidPalpiteForward.messageId;
  const targetChatId = env.invalidPalpiteForward.targetChatId || env.waha.chatId;

  if (!messageId) {
    console.warn('[!palpite] encaminhamento não configurado: INVALID_PALPITE_FORWARD_MESSAGE_ID ausente');
    return { skipped: true, reason: 'messageId não configurado' };
  }

  return forwardMessage({
    chatId: targetChatId,
    messageId
  });
}

async function handleMessage(event) {
  const payload = event.payload || {};
  const chatId = getMessageChatId(payload);
  const text = getMessageText(payload).trim();
  const command = text.toLowerCase();

  // Evita loop: não responde mensagens enviadas pelo próprio bot.
  if (isFromMe(payload)) {
    return { ignored: true, reason: 'Mensagem enviada pelo próprio bot' };
  }

  // O bot só responde/considera mensagens do grupo configurado no .env.
  if (chatId !== env.waha.chatId) {
    return { ignored: true, reason: 'Mensagem de outro chat', chatId };
  }

  const authorId = getMessageAuthorId(payload);
  const senderName = getMessageSenderName(payload);

  // Cadastro dinâmico: quando alguém fala no grupo, salvamos o id e usamos o nome
  // do WhatsApp apenas se ainda não houver nome manual cadastrado.
  if (authorId) {
    await upsertUserName({ whatsappId: authorId, name: senderName, overwrite: false });
  }

  console.log('[WAHA message]', {
    chatId,
    from: payload.from,
    author: payload.author,
    authorId,
    senderName,
    text
  });

  if (['!ping', '/ping'].includes(command)) {
    await sendText({
      chatId,
      text: '🏆 Bot online! Já estou recebendo mensagens neste grupo.'
    });
    return { handled: true, command: 'ping' };
  }

  if (['!agua', '/agua', '!água', '/água'].includes(command)) {
    const result = await sendWaterReminderToChat(chatId);
    return { handled: true, command: 'agua', result };
  }

  if (['!pontos', '/pontos'].includes(command)) {
    const result = await sendRankingToChat(chatId);
    return { handled: true, command: 'pontos', result };
  }

  if (['!meuspontos', '/meuspontos'].includes(command)) {
    const result = await sendMyPointsToChat({ chatId, whatsappId: authorId });
    return { handled: true, command: 'meuspontos', result };
  }

  if (['!meuspalpites', '/meuspalpites'].includes(command)) {
    const result = await sendMyPredictionsToChat({ chatId, whatsappId: authorId });
    return { handled: true, command: 'meuspalpites', result };
  }

  if (['!premios', '/premios'].includes(command)) {
    const result = await sendPrizesToChat(chatId);
    return { handled: true, command: 'premios', result };
  }

  if (['!votos', '/votos'].includes(command)) {
    const result = await sendCurrentVotesToChat(chatId);
    return { handled: true, command: 'votos', result };
  }

  if (['!jogos', '/jogos'].includes(command)) {
    try {
      const result = await sendGamesToChat(chatId);
      return { handled: true, command: 'jogos', result };
    } catch (error) {
      console.error('[!jogos] erro ao consultar football-data.org', {
        status: error?.response?.status,
        data: error?.response?.data,
        message: error?.message
      });

      const apiMessage = error?.response?.data?.message || error?.message || 'erro desconhecido';
      await sendText({
        chatId,
        text: `⚠️ Não consegui consultar os jogos na football-data.org.\nMotivo: ${apiMessage}`
      });

      return { handled: true, command: 'jogos', error: apiMessage };
    }
  }



  if (['!sincronizar', '/sincronizar', '!sync', '/sync'].includes(command)) {
    if (!isAdminAuthor(authorId)) {
      await sendText({ chatId, text: '⛔ Comando restrito ao administrador do bot.' });
      return { handled: true, command: 'sincronizar', unauthorized: true };
    }

    await sendText({
      chatId,
      text: '🔄 Sincronizando jogos de hoje e amanhã e verificando enquetes...'
    });

    try {
      const syncResult = await syncUpcomingMatches({ days: 2 });
      const pollResult = await createDueMatchPolls(chatId);

      const lines = [
        '✅ Sincronização manual concluída.',
        '',
        `📅 Datas verificadas: ${syncResult.dates.join(', ')}`,
        `⚽ Jogos salvos/atualizados: ${syncResult.saved}`,
        `🗳️ Enquetes verificadas: ${pollResult.checked ?? 0}`,
        `✅ Enquetes criadas: ${pollResult.created?.length ?? 0}`,
        `⏭️ Ignoradas: ${pollResult.skipped?.length ?? 0}`
      ];

      if (syncResult.errors?.length) {
        lines.push('', '⚠️ Algumas datas falharam na API:');
        syncResult.errors.forEach((item) => lines.push(`• ${item.date}: ${item.message}`));
      }

      if ((pollResult.created?.length ?? 0) > 0) {
        lines.push('', 'Se havia jogo dentro da janela de 1 hora, a enquete já foi criada.');
      } else {
        lines.push('', 'Nenhuma enquete nova foi criada agora. Isso é normal se o jogo ainda estiver fora da janela de 1 hora ou se a enquete já existir.');
      }

      await sendText({ chatId, text: lines.join('\n') });
      return { handled: true, command: 'sincronizar', syncResult, pollResult };
    } catch (error) {
      const apiMessage = error?.response?.data?.message || error?.message || 'erro desconhecido';
      await sendText({
        chatId,
        text: `⚠️ Não consegui sincronizar agora.
Motivo: ${apiMessage}`
      });
      return { handled: true, command: 'sincronizar', error: apiMessage };
    }
  }

  if (command.startsWith('!reapurar') || command.startsWith('/reapurar') || command.startsWith('!reapurarjogo') || command.startsWith('/reapurarjogo')) {
    if (!isAdminAuthor(authorId)) {
      await sendText({ chatId, text: '⛔ Comando restrito ao administrador do bot.' });
      return { handled: true, command: 'reapurar', unauthorized: true };
    }

    const result = await resetAndRescorePollByCommand({ text, chatId });
    await sendText({ chatId, text: result.message });
    return { handled: true, command: 'reapurar', result };
  }

  if (command.startsWith('!grupo') || command.startsWith('/grupo')) {
    const groupInput = text.replace(/^(!grupo|\/grupo)\s*/i, '').trim();
    try {
      const result = await sendGroupStandingsToChat(chatId, groupInput);
      return { handled: true, command: 'grupo', result };
    } catch (error) {
      const apiMessage = error?.response?.data?.message || error?.message || 'erro desconhecido';
      await sendText({ chatId, text: `⚠️ Não consegui consultar a classificação.
Motivo: ${apiMessage}` });
      return { handled: true, command: 'grupo', error: apiMessage };
    }
  }

  if (['!brasil', '/brasil'].includes(command)) {
    try {
      const result = await sendBrazilInfoToChat(chatId);
      return { handled: true, command: 'brasil', result };
    } catch (error) {
      const apiMessage = error?.response?.data?.message || error?.message || 'erro desconhecido';
      await sendText({ chatId, text: `⚠️ Não consegui consultar os jogos do Brasil.
Motivo: ${apiMessage}` });
      return { handled: true, command: 'brasil', error: apiMessage };
    }
  }

  if (['!artilheiros', '/artilheiros'].includes(command)) {
    try {
      const result = await sendScorersToChat(chatId);
      return { handled: true, command: 'artilheiros', result };
    } catch (error) {
      const apiMessage = error?.response?.data?.message || error?.message || 'erro desconhecido';
      await sendText({ chatId, text: `⚠️ Não consegui consultar a artilharia.
Motivo: ${apiMessage}` });
      return { handled: true, command: 'artilheiros', error: apiMessage };
    }
  }

  if (command.startsWith('!ajustarpontos') || command.startsWith('/ajustarpontos')) {
    const result = await adjustUserPointsByCommand({ requesterWhatsappId: authorId, text });
    await sendText({ chatId, text: result.message });
    return { handled: true, command: 'ajustarpontos', result };
  }

  if (command.startsWith('!nome ') || command.startsWith('/nome ')) {
    const name = text.replace(/^(!nome|\/nome)\s+/i, '').trim();

    if (!name) {
      await sendText({ chatId, text: 'Use assim: !nome Seu Nome' });
      return { handled: true, command: 'nome', ignored: true };
    }

    if (!authorId) {
      await sendText({ chatId, text: 'Não consegui identificar quem enviou a mensagem.' });
      return { handled: true, command: 'nome', ignored: true };
    }

    const result = await upsertUserName({ whatsappId: authorId, name, overwrite: true });
    await sendText({ chatId, text: `Pronto! Vou te mostrar no ranking como: ${name}` });
    return { handled: true, command: 'nome', result };
  }


  if (['!regras', '/regras'].includes(command)) {
    await sendText({
      chatId,
      text: [
        '📜 Regras do bolão',
        '',
        '1️⃣ O bot cria automaticamente as enquetes 1 hora antes de cada jogo do dia.',
        '2️⃣ Cada enquete tem 3 opções: vitória do mandante, empate ou vitória do visitante.',
        '3️⃣ Cada pessoa pode ter apenas 1 voto válido por enquete.',
        '4️⃣ Você pode alterar o voto somente até o horário de início do jogo.',
        '5️⃣ Depois que o jogo começa, votos novos e alterações são ignorados.',
        '6️⃣ A apuração acontece a partir de 2 horas após o início; no mata-mata, a partir de 3 horas para evitar erro da API.',
        '7️⃣ Quem acertar o resultado simples ganha +1 ponto.',
        '8️⃣ Quem mandar !palpite e acertar o placar exato ganha +1 ponto extra.',
        '9️⃣ O palpite de placar também só vale se for enviado antes do início do jogo.',
        '🔟 O ranking pode ser consultado com !pontos.',
        '🔮 Bola de cristal: envie !campeão Brasil para escolher quem será o campeão da Copa. Se acertar, ganha +3 pontos. As escolhas podem ser feitas ou alteradas somente até quarta-feira, 25/06, às 23:59.',
        '🧪 O comando !teste serve apenas para validar o fluxo; o resultado fica salvo no banco, mas não soma pontos no ranking oficial.',
        '',
        'Comandos úteis:',
        '• !jogos — mostra jogos finalizados, em andamento e próximos',
        '• !grupo C — mostra a classificação do grupo',
        '• !brasil — mostra o próximo jogo do Brasil',
        '• !artilheiros — mostra a artilharia da competição principal',
        '• !pontos — mostra o ranking',
        '• !meuspontos — mostra sua pontuação individual',
        '• !meuspalpites — mostra seus palpites da janela atual',
        '• !premios — mostra a premiação oficial',
        '• !palpite 2x1 — registra seu placar se houver uma única enquete aberta',
        '• !palpite 1 2x1 — registra placar quando houver mais de uma enquete aberta',
        '• !nome Seu Nome — define seu nome no ranking',
        '• !cristal — explica a bola de cristal',
        '• !campeão Brasil — escolhe seu campeão da Copa',
        '• !vice França — escolhe seu vice-campeão',
        '• !artilheiro Mbappé — escolhe seu artilheiro',
        '• !campeões — mostra as escolhas da bola de cristal',
        '• !resumosemana — mostra o resumo da semana',
        '• !regras — mostra estas regras',
        '• !teste — cria uma enquete de teste sem pontuar no ranking oficial',
        '• !agua — lembra o admin de beber água',
        '• !reapurar ID — admin: desfaz pontos de uma apuração e tenta apurar novamente'
      ].join('\n')
    });
    return { handled: true, command: 'regras' };
  }



  if (['!cristal', '/cristal'].includes(command)) {
    await sendText({ chatId, text: getCrystalBallHelpMessage() });
    return { handled: true, command: 'cristal' };
  }

  if (command.startsWith('!campeão') || command.startsWith('/campeão') || command.startsWith('!campeao') || command.startsWith('/campeao')) {
    const result = await registerCrystalBallPrediction({
      whatsappId: authorId,
      name: senderName,
      text
    });

    if (!result.saved) {
      await sendText({
        chatId,
        text: `⚠️ ${result.reason}

Exemplo: !campeão Brasil`
      });
      return { handled: true, command: 'campeao', result };
    }

    await sendText({
      chatId,
      text: [
        '🔮 Bola de cristal salva!',
        '',
        `👤 ${result.userName}`,
        `🏆 Campeão escolhido: ${result.team}`,
        result.previousTeam ? `🔁 Palpite anterior: ${result.previousTeam}` : null,
        '',
        'Se esse time for campeão da Copa, você ganha +3 pontos.',
        '⏰ Alterações permitidas somente até quarta-feira, 25/06, às 23:59.'
      ].filter(Boolean).join('\n')
    });

    return { handled: true, command: 'campeao', result };
  }


  if (command.startsWith('!vice') || command.startsWith('/vice')) {
    const result = await registerCrystalBallVicePrediction({ whatsappId: authorId, name: senderName, text });
    if (!result.saved) {
      await sendText({ chatId, text: `⚠️ ${result.reason}

Exemplo: !vice França` });
      return { handled: true, command: 'vice', result };
    }
    await sendText({
      chatId,
      text: [
        '🔮 Vice da bola de cristal salvo!',
        '',
        `👤 ${result.userName}`,
        `🥈 Vice escolhido: ${result.team}`,
        result.previousTeam ? `🔁 Palpite anterior: ${result.previousTeam}` : null,
        '',
        'Se esse time for vice-campeão da Copa, você ganha +2 pontos.',
        '⏰ Alterações permitidas somente até quarta-feira, 25/06, às 23:59.'
      ].filter(Boolean).join('\n')
    });
    return { handled: true, command: 'vice', result };
  }

  if (command.startsWith('!artilheiro') || command.startsWith('/artilheiro')) {
    const result = await registerCrystalBallTopScorerPrediction({ whatsappId: authorId, name: senderName, text });
    if (!result.saved) {
      await sendText({ chatId, text: `⚠️ ${result.reason}

Exemplo: !artilheiro Mbappé` });
      return { handled: true, command: 'artilheiro', result };
    }
    await sendText({
      chatId,
      text: [
        '🔮 Artilheiro da bola de cristal salvo!',
        '',
        `👤 ${result.userName}`,
        `🎯 Artilheiro escolhido: ${result.team}`,
        result.previousTeam ? `🔁 Palpite anterior: ${result.previousTeam}` : null,
        '',
        'Se esse jogador for artilheiro da Copa, você ganha +2 pontos.',
        '⏰ Alterações permitidas somente até quarta-feira, 25/06, às 23:59.'
      ].filter(Boolean).join('\n')
    });
    return { handled: true, command: 'artilheiro', result };
  }

  if (['!campeões', '/campeões', '!campeoes', '/campeoes'].includes(command)) {
    const result = await sendCrystalBallPredictionsToChat(chatId);
    return { handled: true, command: 'campeoes', result };
  }

  if (command.startsWith('!apuracampeão') || command.startsWith('/apuracampeão') || command.startsWith('!apuracampeao') || command.startsWith('/apuracampeao')) {
    if (!isAdminAuthor(authorId)) {
      await sendText({ chatId, text: '⛔ Comando restrito ao administrador do bot.' });
      return { handled: true, command: 'apuracampeao', ignored: true };
    }

    const championTeam = text.replace(/^(!apuracampeão|\/apuracampeão|!apuracampeao|\/apuracampeao)\s+/i, '').trim();
    const result = await awardCrystalBallChampion({ championTeam });

    if (!result.awarded) {
      await sendText({ chatId, text: `⚠️ ${result.reason}` });
      return { handled: true, command: 'apuracampeao', result };
    }

    const lines = [
      '🔮 Apuração da bola de cristal',
      '',
      `🏆 Campeão: ${result.championTeam}`,
      `🎁 Prêmio: +${result.points} pontos`,
      ''
    ];

    if (result.winnerCount === 0) {
      lines.push('Ninguém acertou o campeão.');
    } else {
      lines.push('✅ Acertaram:');
      result.winners.forEach((winner) => lines.push(`• ${winner}`));
    }

    await sendText({ chatId, text: lines.join('\n') });
    await sendRankingToChat(chatId);

    return { handled: true, command: 'apuracampeao', result };
  }


  if (command.startsWith('!apuravice') || command.startsWith('/apuravice')) {
    if (!isAdminAuthor(authorId)) {
      await sendText({ chatId, text: '⛔ Comando restrito ao administrador do bot.' });
      return { handled: true, command: 'apuravice', ignored: true };
    }
    const viceTeam = text.replace(/^(!apuravice|\/apuravice)\s+/i, '').trim();
    const result = await awardCrystalBallVice({ viceTeam });
    if (!result.awarded) {
      await sendText({ chatId, text: `⚠️ ${result.reason}` });
      return { handled: true, command: 'apuravice', result };
    }
    const lines = ['🔮 Apuração do vice da bola de cristal', '', `🥈 Vice: ${result.viceTeam}`, `🎁 Prêmio: +${result.points} pontos`, ''];
    if (result.winnerCount === 0) lines.push('Ninguém acertou o vice.');
    else { lines.push('✅ Acertaram:'); result.winners.forEach((winner) => lines.push(`• ${winner}`)); }
    await sendText({ chatId, text: lines.join('\n') });
    await sendRankingToChat(chatId);
    return { handled: true, command: 'apuravice', result };
  }

  if (command.startsWith('!apuraartilheiro') || command.startsWith('/apuraartilheiro')) {
    if (!isAdminAuthor(authorId)) {
      await sendText({ chatId, text: '⛔ Comando restrito ao administrador do bot.' });
      return { handled: true, command: 'apuraartilheiro', ignored: true };
    }
    const topScorer = text.replace(/^(!apuraartilheiro|\/apuraartilheiro)\s+/i, '').trim();
    const result = await awardCrystalBallTopScorer({ topScorer });
    if (!result.awarded) {
      await sendText({ chatId, text: `⚠️ ${result.reason}` });
      return { handled: true, command: 'apuraartilheiro', result };
    }
    const lines = ['🔮 Apuração do artilheiro da bola de cristal', '', `🎯 Artilheiro: ${result.topScorer}`, `🎁 Prêmio: +${result.points} pontos`, ''];
    if (result.winnerCount === 0) lines.push('Ninguém acertou o artilheiro.');
    else { lines.push('✅ Acertaram:'); result.winners.forEach((winner) => lines.push(`• ${winner}`)); }
    await sendText({ chatId, text: lines.join('\n') });
    await sendRankingToChat(chatId);
    return { handled: true, command: 'apuraartilheiro', result };
  }

  if (['!resumosemana', '/resumosemana', '!resumo_semana', '/resumo_semana'].includes(command)) {
    const result = await sendWeeklySummaryToChat(chatId, { force: true });
    return { handled: true, command: 'resumosemana', result };
  }

  if (['!resumodia', '/resumodia', '!resumo_dia', '/resumo_dia'].includes(command)) {
    const result = await sendDailySummaryToChat(chatId, { force: true });
    return { handled: true, command: 'resumodia', result };
  }


  if (command.startsWith('!classifica') || command.startsWith('/classifica') || command.startsWith('!classificado') || command.startsWith('/classificado') || command.startsWith('!passa') || command.startsWith('/passa') || command.startsWith('!avanca') || command.startsWith('/avanca') || command.startsWith('!avança') || command.startsWith('/avança')) {
    const result = await registerQualificationPrediction({
      chatId,
      whatsappId: authorId,
      name: senderName,
      text
    });

    if (!result.saved) {
      await sendText({
        chatId,
        text: `⚠️ ${result.reason}\n\nExemplo: !classifica Brasil`
      });
      const forwardResult = await forwardInvalidPalpiteMessage();
      return { handled: true, command: 'classifica', result, forwardResult };
    }

    await sendText({
      chatId,
      text: [
        '✅ Palpite de classificado salvo!',
        '',
        `⚽ ${result.match}`,
        `🏆 ${result.userName}: ${result.qualifiedTeam}`,
        '',
        'Se esse time se classificar, ganha +1 ponto no mata-mata.'
      ].join('\n')
    });

    return { handled: true, command: 'classifica', result };
  }

  if (command.startsWith('!palpite') || command.startsWith('/palpite')) {
    const result = await registerExactScorePrediction({
      chatId,
      whatsappId: authorId,
      name: senderName,
      text
    });

    if (!result.saved) {
      await sendText({
        chatId,
        text: `⚠️ ${result.reason}\n\nExemplo: !palpite 2x1`
      });
      const forwardResult = await forwardInvalidPalpiteMessage();
      return { handled: true, command: 'palpite', result, forwardResult };
    }

    await sendText({
      chatId,
      text: [
        '✅ Palpite de placar salvo!',
        '',
        `⚽ ${result.match}`,
        `🎯 ${result.userName}: ${result.homeScore} x ${result.awayScore}`,
        '',
        'Se acertar o placar exato, ganha +1 ponto extra.'
      ].join('\n')
    });

    return { handled: true, command: 'palpite', result };
  }

  if (['!teste', '/teste'].includes(command)) {
    const result = await createQuickTestPoll();
    return { handled: true, command: 'teste', result };
  }

  return { handled: true, command: null };
}

webhooksRouter.post('/waha', async (req, res, next) => {
  try {
    const event = req.body;

    if (['poll.vote', 'poll.vote.failed'].includes(event?.event)) {
      const result = await registerPollVote(event);
      return res.json({ ok: true, result });
    }

    if (event?.event === 'message') {
      const result = await handleMessage(event);
      return res.json({ ok: true, result });
    }

    return res.json({ ok: true, ignored: true, reason: 'Evento não tratado', event: event?.event });
  } catch (error) {
    next(error);
  }
});
