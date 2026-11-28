import dotenv from 'dotenv';

dotenv.config();

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Variável de ambiente obrigatória não configurada: ${name}`);
  return value;
}

const footballCompetitions = (process.env.FOOTBALL_COMPETITIONS || '')
  .split(',')
  .map((item) => item.trim().toUpperCase())
  .filter(Boolean);

const footballPrimaryCompetition = String(
  process.env.FOOTBALL_PRIMARY_COMPETITION || footballCompetitions[0] || 'WC'
).trim().toUpperCase();

export const env = {
  port: Number(process.env.PORT || 3000),
  nodeEnv: process.env.NODE_ENV || 'development',
  timezone: process.env.TZ || 'America/Sao_Paulo',
  databaseUrl: required('DATABASE_URL'),
  waha: {
    baseUrl: required('WAHA_BASE_URL'),
    session: process.env.WAHA_SESSION || 'default',
    apiKey: process.env.WAHA_API_KEY || '',
    chatId: required('WAHA_CHAT_ID')
  },
  footballData: {
    baseUrl: process.env.FOOTBALL_DATA_BASE_URL || 'https://api.football-data.org/v4',
    token: required('FOOTBALL_DATA_TOKEN'),
    competitions: footballCompetitions,
    primaryCompetition: footballPrimaryCompetition
  },
  cron: {
    syncMatches: process.env.SYNC_MATCHES_CRON || '0 11 * * *',
    syncMatchesSilent: process.env.SYNC_MATCHES_SILENT_CRON || '5 0 * * *',
    createDuePolls: process.env.CREATE_DUE_POLLS_CRON || '*/5 * * * *',
    scoreDuePolls: process.env.SCORE_DUE_POLLS_CRON || '*/10 * * * *',
    dailySummary: process.env.DAILY_SUMMARY_CRON || process.env.SCORE_DUE_POLLS_CRON || '*/10 * * * *',
    createPolls: process.env.CREATE_POLLS_CRON || '0 8 * * *',
    scorePolls: process.env.SCORE_POLLS_CRON || '0 7 * * *'
  },
  polls: {
    openBeforeMinutes: Number(process.env.MATCH_POLL_OPEN_BEFORE_MINUTES || 60),
    pinMessage: String(process.env.PIN_POLL_MESSAGE || 'true').toLowerCase() === 'true',
    unpinOnMatchStart: String(process.env.UNPIN_POLL_ON_MATCH_START || 'true').toLowerCase() === 'true'
  },
  invalidPalpiteForward: {
    enabled: String(process.env.FORWARD_ON_INVALID_PALPITE || 'false').toLowerCase() === 'true',
    messageId: process.env.INVALID_PALPITE_FORWARD_MESSAGE_ID || '',
    targetChatId: process.env.INVALID_PALPITE_FORWARD_TARGET_CHAT_ID || process.env.WAHA_CHAT_ID || ''
  },
  waterReminder: {
    enabled: String(process.env.WATER_REMINDER_ENABLED || 'false').toLowerCase() === 'true',
    targetText: process.env.WATER_REMINDER_TARGET_TEXT || '',
    dailyCount: Number(process.env.WATER_REMINDER_DAILY_COUNT || 3),
    startHour: Number(process.env.WATER_REMINDER_START_HOUR || 9),
    endHour: Number(process.env.WATER_REMINDER_END_HOUR || 22)
  },
  admin: {
    whatsappNumber: process.env.ADMIN_WHATSAPP_NUMBER || '',
    whatsappId: process.env.ADMIN_WHATSAPP_ID || ''
  }
};
