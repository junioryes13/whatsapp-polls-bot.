import cron from 'node-cron';
import { env } from '../config/env.js';
import {
  createDueMatchPolls,
  scoreDueRealPolls,
  scoreDueTestPolls,
  syncTodayMatches,
  syncTodayMatchesAndSendList,
  sendWeeklySummaryToChat,
  sendAutomaticDailySummaryToChat,
  sendDueTenMinuteReminders,
  sendStartedMatchNotifications,
  sendWaterReminderToChat
} from '../services/pollService.js';

function runSafely(name, fn) {
  return async () => {
    try {
      console.log(`[cron] Iniciando: ${name}`);
      const result = await fn();
      console.log(`[cron] Finalizado: ${name}`, result);
    } catch (error) {
      console.error(`[cron] Erro em ${name}:`, error);
    }
  };
}

let waterReminderState = {
  dateKey: null,
  slots: [],
  sent: new Set()
};

function getLocalDateParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: env.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(date).reduce((acc, part) => {
    if (part.type !== 'literal') acc[part.type] = part.value;
    return acc;
  }, {});

  return {
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute)
  };
}

function buildWaterReminderSlots() {
  const count = Math.max(1, Math.min(12, Number(env.waterReminder?.dailyCount || 3)));
  const startHour = Math.max(0, Math.min(23, Number(env.waterReminder?.startHour ?? 9)));
  const endHour = Math.max(startHour, Math.min(23, Number(env.waterReminder?.endHour ?? 22)));
  const slots = new Set();

  while (slots.size < count) {
    const hour = startHour + Math.floor(Math.random() * (endHour - startHour + 1));
    const minute = Math.floor(Math.random() * 60);
    slots.add(`${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`);
  }

  return Array.from(slots).sort();
}

function refreshWaterReminderScheduleIfNeeded(now = new Date()) {
  const { dateKey } = getLocalDateParts(now);
  if (waterReminderState.dateKey !== dateKey) {
    waterReminderState = {
      dateKey,
      slots: buildWaterReminderSlots(),
      sent: new Set()
    };
    console.log('[agua] horários aleatórios do dia', {
      dateKey,
      slots: waterReminderState.slots,
      timezone: env.timezone
    });
  }
}

async function sendRandomWaterReminderIfDue() {
  if (!env.waterReminder?.enabled) return { sent: false, reason: 'desativado' };

  const now = new Date();
  refreshWaterReminderScheduleIfNeeded(now);
  const { dateKey, hour, minute } = getLocalDateParts(now);
  const slot = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  const key = `${dateKey} ${slot}`;

  if (!waterReminderState.slots.includes(slot)) {
    return { sent: false, reason: 'fora do horário sorteado', slot };
  }

  if (waterReminderState.sent.has(key)) {
    return { sent: false, reason: 'já enviado', slot };
  }

  waterReminderState.sent.add(key);
  return sendWaterReminderToChat(env.waha.chatId);
}

export function startScheduler() {
  // 11:00: consulta a API externa uma vez, salva a lista de jogos do dia no banco.
  cron.schedule(env.cron.syncMatches, runSafely('syncTodayMatchesAndSendList', syncTodayMatchesAndSendList), {
    timezone: env.timezone
  });

  // A cada 5 min: abre enquetes que estejam a 1h ou menos do início.
  // Esta rotina consulta apenas o banco local; não chama a football-data.org.
  cron.schedule(env.cron.createDuePolls, runSafely('createDueMatchPolls', createDueMatchPolls), {
    timezone: env.timezone
  });

  // A cada 5 min: avisa quando um jogo começa. Mensagem curta para não poluir o grupo.
  cron.schedule(env.cron.createDuePolls, runSafely('sendStartedMatchNotifications', sendStartedMatchNotifications), {
    timezone: env.timezone
  });

  // A cada minuto: lembra faltando 10 minutos para o jogo começar.
  cron.schedule('* * * * *', runSafely('sendDueTenMinuteReminders', sendDueTenMinuteReminders), {
    timezone: env.timezone
  });

  // A cada minuto: verifica se caiu em um dos horários aleatórios de lembrar o admin de beber água.
  refreshWaterReminderScheduleIfNeeded();
  cron.schedule('* * * * *', runSafely('sendRandomWaterReminderIfDue', sendRandomWaterReminderIfDue), {
    timezone: env.timezone
  });

  // A cada 10 min: consulta resultados somente de enquetes cujo jogo começou há 2h+.
  cron.schedule(env.cron.scoreDuePolls, runSafely('scoreDueRealPolls', scoreDueRealPolls), {
    timezone: env.timezone
  });

  // A cada 10 min: tenta enviar o resumo diário do dia anterior depois da meia-noite.
  cron.schedule(env.cron.dailySummary, runSafely('sendAutomaticDailySummaryToChat', sendAutomaticDailySummaryToChat), {
    timezone: env.timezone
  });

  // A cada 10 min: tenta enviar o resumo semanal no domingo à noite ou na segunda de manhã.
  // A função só envia quando não houver jogos/enquetes pendentes na semana.
  cron.schedule(env.cron.scoreDuePolls, runSafely('sendWeeklySummaryToChat', sendWeeklySummaryToChat), {
    timezone: env.timezone
  });

  // Enquetes de teste precisam ser apuradas rápido, por isso roda a cada minuto.
  cron.schedule('* * * * *', runSafely('scoreDueTestPolls', scoreDueTestPolls), {
    timezone: env.timezone
  });

  console.log(`[cron] Sincronizar e enviar jogos do dia: ${env.cron.syncMatches} (${env.timezone})`);
  console.log(`[cron] Criar enquetes 1h antes: ${env.cron.createDuePolls} (${env.timezone})`);
  console.log(`[cron] Aviso de início de jogo: ${env.cron.createDuePolls} (${env.timezone})`);
  console.log(`[cron] Lembrete 10 minutos: * * * * * (${env.timezone})`);
  console.log(`[cron] Água do admin: horários aleatórios (${env.timezone})`);
  console.log(`[cron] Pontuar jogos após 2h: ${env.cron.scoreDuePolls} (${env.timezone})`);
  console.log(`[cron] Resumo diário: ${env.cron.dailySummary} (${env.timezone})`);
  console.log(`[cron] Resumo semanal: ${env.cron.scoreDuePolls} (${env.timezone})`);
  console.log(`[cron] Pontuar enquetes de teste: * * * * * (${env.timezone})`);

  // Recuperação ao iniciar o bot: se ele ficou desligado, sincroniza os jogos do dia,
  // cria enquetes que já estejam dentro da janela de 1h e tenta apurar pendências.
  runSafely('startupRecovery', async () => {
    const sync = await syncTodayMatches();
    const created = await createDueMatchPolls();
    const started = await sendStartedMatchNotifications();
    const reminders = await sendDueTenMinuteReminders();
    const scored = await scoreDueRealPolls();
    const dailySummary = await sendAutomaticDailySummaryToChat();
    return { sync, created, started, reminders, scored, dailySummary };
  })();
}
