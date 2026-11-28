import { query, transaction } from '../db/pool.js';
import { env } from '../config/env.js';
import { getMatchesByDate, getMatchesByDateRange, getMatchesForLocalDate, getMatchById, getSimpleResult, getTodayMatchesAndFirstTomorrow, getNextMatch, getCompetitionStandings, getCompetitionScorers } from './footballDataService.js';
import { pinMessage, sendPoll, sendText, unpinMessage } from './wahaService.js';
import { formatKickoffBR, todayISODate, localISODateFromUTC, addDaysToISODate } from '../utils/date.js';

function normalizeWahaMessageId(value) {
  if (!value) return null;
  if (typeof value === 'string') return value;
  return value._serialized || value.id?._serialized || value.id || null;
}

function buildPoll(match) {
  const knockout = isKnockoutMatch(match);
  const question = knockout
    ? [
        'Palpite do jogo no tempo regular:',
        '',
        `${match.homeTeam} x ${match.awayTeam}`,
        '',
        `Início: ${formatKickoffBR(match.utcDate)}`,
        '',
        'Mata-mata: esta enquete vale para o resultado do tempo regular.',
        'Neste bolão, tempo regular = 90 min + prorrogação.',
        'Se votar em um time vencendo, o classificado fica subentendido.',
        `Se votar em empate, escolha quem passa com: !classifica ${match.homeTeam}`
      ].join('\n')
    : `Palpite do jogo:\n\n${match.homeTeam} x ${match.awayTeam}\n\nInício: ${formatKickoffBR(match.utcDate)}`;
  const options = [
    `${match.homeTeam} vence`,
    'Empate',
    `${match.awayTeam} vence`
  ];
  const optionMap = [
    { optionText: options[0], resultValue: 'HOME' },
    { optionText: options[1], resultValue: 'DRAW' },
    { optionText: options[2], resultValue: 'AWAY' }
  ];
  return { question, options, optionMap };
}

function getScoreFromResult(resultValue) {
  if (resultValue === 'HOME') return { homeScore: 1, awayScore: 0 };
  if (resultValue === 'AWAY') return { homeScore: 0, awayScore: 1 };
  return { homeScore: 0, awayScore: 0 };
}

function getResultLabel(resultValue) {
  if (resultValue === 'HOME') return 'vitória do mandante';
  if (resultValue === 'AWAY') return 'vitória do visitante';
  if (resultValue === 'DRAW') return 'empate';
  return resultValue;
}

function getBetResultLabel(resultValue, homeTeam = 'mandante', awayTeam = 'visitante') {
  if (resultValue === 'HOME') return `vitória de ${homeTeam}`;
  if (resultValue === 'AWAY') return `vitória de ${awayTeam}`;
  if (resultValue === 'DRAW') return 'empate';
  return resultValue || 'resultado não identificado';
}


function normalizeTextForCommand(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function isKnockoutRaw(raw = {}) {
  const stage = String(raw?.stage || '').trim().toUpperCase();
  return Boolean(stage && stage !== 'GROUP_STAGE');
}

function isKnockoutMatch(match = {}) {
  return isKnockoutRaw(match.raw || match);
}

function getNumberOrNull(value) {
  return Number.isInteger(value) ? value : (Number.isFinite(Number(value)) ? Number(value) : null);
}

function getPenaltyScore(match = {}) {
  const rawScore = match.raw?.score || match.score || {};
  const home = getNumberOrNull(rawScore.penalties?.home);
  const away = getNumberOrNull(rawScore.penalties?.away);

  if (Number.isInteger(home) && Number.isInteger(away)) {
    return { homeScore: home, awayScore: away };
  }

  return null;
}

function getConsideredMatchScore(match = {}) {
  const rawScore = match.raw?.score || match.score || {};
  const duration = String(rawScore.duration || '').trim().toUpperCase();

  const regularHome = getNumberOrNull(rawScore.regularTime?.home);
  const regularAway = getNumberOrNull(rawScore.regularTime?.away);
  const extraHome = getNumberOrNull(rawScore.extraTime?.home);
  const extraAway = getNumberOrNull(rawScore.extraTime?.away);
  const fullHome = getNumberOrNull(rawScore.fullTime?.home ?? match.homeScore ?? match.home_score);
  const fullAway = getNumberOrNull(rawScore.fullTime?.away ?? match.awayScore ?? match.away_score);
  const penalties = getPenaltyScore(match);

  // Regra do bolão: "tempo regular" = 90 minutos + prorrogação.
  // Pênaltis não entram no placar do palpite/enquete; ficam apenas como detalhe.
  if (Number.isInteger(regularHome) && Number.isInteger(regularAway)) {
    const hasExtra = Number.isInteger(extraHome) && Number.isInteger(extraAway);
    return {
      homeScore: regularHome + (hasExtra ? extraHome : 0),
      awayScore: regularAway + (hasExtra ? extraAway : 0),
      source: hasExtra ? 'regularTime+extraTime' : 'regularTime'
    };
  }

  // Algumas respostas em pênaltis vêm com fullTime acumulado com os pênaltis.
  // Ex.: fullTime 3x5 e penalties 2x4 => placar antes dos pênaltis 1x1.
  if (
    duration === 'PENALTY_SHOOTOUT'
    && penalties
    && Number.isInteger(fullHome)
    && Number.isInteger(fullAway)
    && fullHome >= penalties.homeScore
    && fullAway >= penalties.awayScore
  ) {
    return {
      homeScore: fullHome - penalties.homeScore,
      awayScore: fullAway - penalties.awayScore,
      source: 'fullTime-minus-penalties'
    };
  }

  if (Number.isInteger(fullHome) && Number.isInteger(fullAway)) {
    return { homeScore: fullHome, awayScore: fullAway, source: 'fullTime' };
  }

  return { homeScore: null, awayScore: null, source: null };
}

// Mantém compatibilidade com os pontos do código que ainda chamam esse nome.
function getRegularTimeScore(match = {}) {
  return getConsideredMatchScore(match);
}

function formatKnockoutScoreSuffix(match = {}) {
  const rawScore = match.raw?.score || match.score || {};
  const duration = String(rawScore.duration || '').trim().toUpperCase();
  const penalties = getPenaltyScore(match);

  if (penalties) {
    return ` (pênaltis: ${penalties.homeScore} x ${penalties.awayScore})`;
  }

  if (duration === 'EXTRA_TIME') {
    return ' (após prorrogação)';
  }

  return '';
}

function getQualificationWinner(match = {}) {
  const rawScore = match.raw?.score || match.score || {};
  const winner = String(rawScore.winner || '').trim().toUpperCase();

  if (winner === 'HOME_TEAM' || winner === 'HOME') return 'HOME';
  if (winner === 'AWAY_TEAM' || winner === 'AWAY') return 'AWAY';

  // Em mata-mata, algumas respostas da API vêm com score.winner vazio,
  // especialmente em disputa por pênaltis. Nesses casos, usamos fallbacks
  // preservando a diferença entre resultado no tempo regular e classificado.
  const matchResult = String(match.result || '').trim().toUpperCase();
  if (matchResult === 'HOME' || matchResult === 'HOME_TEAM') return 'HOME';
  if (matchResult === 'AWAY' || matchResult === 'AWAY_TEAM') return 'AWAY';

  const penaltiesHome = getNumberOrNull(rawScore.penalties?.home);
  const penaltiesAway = getNumberOrNull(rawScore.penalties?.away);
  if (Number.isInteger(penaltiesHome) && Number.isInteger(penaltiesAway) && penaltiesHome !== penaltiesAway) {
    return penaltiesHome > penaltiesAway ? 'HOME' : 'AWAY';
  }

  const fullHome = getNumberOrNull(rawScore.fullTime?.home ?? match.homeScore ?? match.home_score);
  const fullAway = getNumberOrNull(rawScore.fullTime?.away ?? match.awayScore ?? match.away_score);
  if (Number.isInteger(fullHome) && Number.isInteger(fullAway) && fullHome !== fullAway) {
    return fullHome > fullAway ? 'HOME' : 'AWAY';
  }

  return null;
}

function getQualifiedTeamName(resultValue, homeTeam, awayTeam) {
  if (resultValue === 'HOME') return homeTeam;
  if (resultValue === 'AWAY') return awayTeam;
  return 'Classificado indefinido';
}

function getDurationLabel(match = {}) {
  const rawScore = match.raw?.score || match.score || {};
  const duration = String(rawScore.duration || '').trim().toUpperCase();

  if (duration === 'PENALTY_SHOOTOUT') return 'pênaltis';
  if (duration === 'EXTRA_TIME') return 'prorrogação';
  if (duration === 'REGULAR') return 'tempo normal';
  return null;
}

function formatDateTimeBR(value) {
  if (!value) return 'horário não informado';
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    dateStyle: 'short',
    timeStyle: 'short'
  }).format(new Date(value));
}


function normalizeWahaTimestampToMs(value) {
  if (value === null || value === undefined || value === '') return null;

  if (typeof value === 'string') {
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return normalizeWahaTimestampToMs(numeric);

    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;

  // WAHA/WhatsApp pode entregar timestamp em segundos, milissegundos ou microssegundos,
  // dependendo do campo usado no payload. Normalizamos tudo para milissegundos.
  if (value > 1e15) return Math.floor(value / 1000); // microssegundos -> ms
  if (value > 1e12) return Math.floor(value);        // ms
  return Math.floor(value * 1000);                   // segundos -> ms
}

function getFirstDefined(...values) {
  return values.find((value) => value !== undefined && value !== null && value !== '');
}

async function upsertMatch(client, match) {
  const result = getSimpleResult(match.homeScore, match.awayScore);
  const { rows } = await client.query(
    `INSERT INTO matches (
      external_match_id, competition_code, competition_name, home_team, away_team,
      utc_date, status, home_score, away_score, result, raw, updated_at
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now())
    ON CONFLICT (external_match_id) DO UPDATE SET
      competition_code = EXCLUDED.competition_code,
      competition_name = EXCLUDED.competition_name,
      home_team = EXCLUDED.home_team,
      away_team = EXCLUDED.away_team,
      utc_date = EXCLUDED.utc_date,
      status = EXCLUDED.status,
      home_score = EXCLUDED.home_score,
      away_score = EXCLUDED.away_score,
      result = EXCLUDED.result,
      raw = EXCLUDED.raw,
      updated_at = now()
    RETURNING *`,
    [
      match.externalMatchId,
      match.competitionCode,
      match.competitionName,
      match.homeTeam,
      match.awayTeam,
      match.utcDate,
      match.status,
      match.homeScore,
      match.awayScore,
      result,
      match.raw
    ]
  );
  return rows[0];
}

async function pollAlreadyExists(client, matchId, chatId) {
  const { rows } = await client.query(
    'SELECT id FROM polls WHERE match_id = $1 AND chat_id = $2 AND status <> $3 LIMIT 1',
    [matchId, chatId, 'CANCELLED']
  );
  return rows.length > 0;
}

async function createPollForMatch(client, match, chatId = env.waha.chatId, { shouldPin = true } = {}) {
  const dbMatch = await upsertMatch(client, match);
  const exists = await pollAlreadyExists(client, dbMatch.id, chatId);
  if (exists) {
    return {
      skipped: true,
      match: `${match.homeTeam} x ${match.awayTeam}`,
      reason: 'Enquete já existe'
    };
  }

  const { question, options, optionMap } = buildPoll(match);
  const wahaResponse = await sendPoll({
    chatId,
    name: question,
    options,
    multipleAnswers: false
  });

  const whatsappPollId = normalizeWahaMessageId(wahaResponse.id) || normalizeWahaMessageId(wahaResponse);
  if (!whatsappPollId) throw new Error('WAHA não retornou o id da enquete.');

  if (env.polls?.pinMessage && shouldPin) {
    try {
      await pinMessage({
        chatId,
        messageId: whatsappPollId,
        duration: 86400
      });
      console.log('[poll pin] enquete fixada', { chatId, whatsappPollId });
    } catch (error) {
      console.error('[poll pin] não foi possível fixar a enquete', {
        chatId,
        whatsappPollId,
        status: error?.response?.status,
        data: error?.response?.data,
        message: error?.message
      });
    }
  }

  const scoreDelayMinutes = isKnockoutRaw(dbMatch.raw || {}) ? 180 : 120;
  const pollInsert = await client.query(
    `INSERT INTO polls (whatsapp_poll_id, match_id, chat_id, question, poll_open_at, result_check_after)
     VALUES ($1,$2,$3,$4,$5,$6)
     RETURNING *`,
    [
      whatsappPollId,
      dbMatch.id,
      chatId,
      question,
      new Date(new Date(dbMatch.utc_date).getTime() - 60 * 60 * 1000).toISOString(),
      new Date(new Date(dbMatch.utc_date).getTime() + scoreDelayMinutes * 60 * 1000).toISOString()
    ]
  );

  const poll = pollInsert.rows[0];
  for (const option of optionMap) {
    await client.query(
      `INSERT INTO poll_options (poll_id, option_text, result_value)
       VALUES ($1,$2,$3)`,
      [poll.id, option.optionText, option.resultValue]
    );
  }

  return {
    pollId: poll.id,
    whatsappPollId,
    matchId: dbMatch.id,
    match: `${match.homeTeam} x ${match.awayTeam}`,
    kickoff: dbMatch.utc_date,
    finishAt: match.raw?.finishAt || null,
    finalResult: match.raw?.finalResult || null,
    isKnockout: isKnockoutMatch(match)
  };
}

export async function createTodayPolls(date = todayISODate(env.timezone)) {
  const matches = await getMatchesByDate(date);
  const scheduledMatches = matches.filter((match) => ['SCHEDULED', 'TIMED', 'IN_PLAY', 'PAUSED'].includes(match.status));

  const created = [];
  const skipped = [];

  for (const match of scheduledMatches) {
    const result = await transaction(async (client) => createPollForMatch(client, match));
    if (result?.skipped) skipped.push(result);
    else if (result) created.push(result);
  }

  if (created.length === 0 && skipped.length === 0) {
    await sendText({ text: `Não encontrei jogos disponíveis para criar enquetes em ${date}.` });
  }

  return { date, totalMatches: matches.length, created, skipped };
}


function dbMatchToFootballMatch(row) {
  return {
    externalMatchId: row.external_match_id,
    competitionCode: row.competition_code,
    competitionName: row.competition_name,
    homeTeam: row.home_team,
    awayTeam: row.away_team,
    utcDate: row.utc_date instanceof Date ? row.utc_date.toISOString() : row.utc_date,
    status: row.status,
    homeScore: row.home_score,
    awayScore: row.away_score,
    raw: row.raw || {}
  };
}

export async function syncTodayMatches(date = todayISODate(env.timezone)) {
  const matches = await getMatchesForLocalDate(date);
  const saved = [];

  await transaction(async (client) => {
    for (const match of matches) {
      const dbMatch = await upsertMatch(client, match);
      saved.push({
        id: dbMatch.id,
        externalMatchId: dbMatch.external_match_id,
        competitionCode: dbMatch.competition_code,
        competitionName: dbMatch.competition_name,
        homeTeam: dbMatch.home_team,
        awayTeam: dbMatch.away_team,
        match: `${dbMatch.home_team} x ${dbMatch.away_team}`,
        kickoff: dbMatch.utc_date,
        status: dbMatch.status
      });
    }
  });

  saved.sort((a, b) => new Date(a.kickoff).getTime() - new Date(b.kickoff).getTime());

  return { date, saved: saved.length, matches: saved };
}

export async function syncUpcomingMatches({ startDate = todayISODate(env.timezone), days = 2 } = {}) {
  const parsedDays = Math.max(1, Math.min(Number(days) || 2, 3));
  const dates = Array.from({ length: parsedDays }, (_, index) => addDaysToISODate(startDate, index));
  const matchesByExternalId = new Map();
  const results = [];
  const errors = [];

  for (const date of dates) {
    try {
      const result = await syncTodayMatches(date);
      results.push(result);

      for (const match of result.matches || []) {
        matchesByExternalId.set(match.externalMatchId || `${match.match}-${match.kickoff}`, match);
      }
    } catch (error) {
      errors.push({
        date,
        message: error?.response?.data?.message || error?.message || 'erro desconhecido'
      });
    }
  }

  if (results.length === 0 && errors.length > 0) {
    const error = new Error(`Falha ao sincronizar jogos: ${errors.map((item) => `${item.date}: ${item.message}`).join(' | ')}`);
    error.syncErrors = errors;
    throw error;
  }

  const matches = Array.from(matchesByExternalId.values())
    .sort((a, b) => new Date(a.kickoff).getTime() - new Date(b.kickoff).getTime());

  return {
    startDate,
    days: parsedDays,
    dates,
    saved: matches.length,
    matches,
    results,
    errors
  };
}

function formatSyncedMatchLine(match, index) {
  const time = new Intl.DateTimeFormat('pt-BR', {
    timeZone: env.timezone,
    hour: '2-digit',
    minute: '2-digit'
  }).format(new Date(match.kickoff));

  const competition = match.competitionName ? ` (${match.competitionName})` : '';
  const status = match.status && !['SCHEDULED', 'TIMED'].includes(String(match.status).toUpperCase()) ? ` — ${formatMatchStatusLabel(match.status)}` : '';
  return `${index}. ${time} — ${match.match}${competition}${status}`;
}

function normalizeTeamKey(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function isBrazilMatch(match) {
  const home = normalizeTeamKey(match.homeTeam);
  const away = normalizeTeamKey(match.awayTeam);
  return ['brasil', 'brazil'].includes(home) || ['brasil', 'brazil'].includes(away);
}

const BRAZIL_MATCH_DAY_MESSAGE = 'HOJE TEM BRASIL CARALHO 🇧🇷🇧🇷🇧🇷🇧🇷🇧🇷🇧🇷🇧🇷🇧🇷🇧🇷⚽️⚽️⚽️⚽️🎊🎊🎊🎊🎊🎉🎉🎉🎉';

export async function syncTodayMatchesAndSendList({
  date = todayISODate(env.timezone),
  chatId = env.waha.chatId
} = {}) {
  const result = await syncTodayMatches(date);
  const lines = [
    '⚽ Jogos de hoje',
    '',
    `📅 ${date}`
  ];

  if (!result.matches.length) {
    lines.push('Nenhum jogo encontrado para hoje nas competições configuradas.');
  } else {
    result.matches.forEach((match, index) => lines.push(formatSyncedMatchLine(match, index + 1)));
    lines.push('');
    lines.push('🗳️ As enquetes serão criadas automaticamente 1 hora antes de cada jogo.');
    lines.push('⛔ Os votos e palpites fecham no horário de início de cada partida.');
  }

  await sendText({ chatId, text: lines.join('\n') });

  const hasBrazilToday = result.matches.some(isBrazilMatch);
  if (hasBrazilToday) {
    await sendText({ chatId, text: BRAZIL_MATCH_DAY_MESSAGE });
  }

  return { ...result, sent: true, brazilMatchDayMessageSent: hasBrazilToday };
}

export async function createDueMatchPolls(chatId = env.waha.chatId) {
  const { rows } = await query(
    `SELECT m.*
     FROM matches m
     WHERE COALESCE(m.competition_code, '') <> 'TEST'
       AND m.status IN ('SCHEDULED', 'TIMED')
       AND m.utc_date > now()
       AND now() >= m.utc_date - interval '60 minutes'
       AND NOT EXISTS (
         SELECT 1 FROM polls p
         WHERE p.match_id = m.id
           AND p.chat_id = $1
           AND p.status <> 'CANCELLED'
       )
     ORDER BY m.utc_date ASC, m.id ASC`,
    [chatId]
  );

  const created = [];
  const skipped = [];
  const kickoffCounts = rows.reduce((acc, row) => {
    const key = new Date(row.utc_date).toISOString();
    acc.set(key, (acc.get(key) || 0) + 1);
    return acc;
  }, new Map());

  for (const row of rows) {
    const match = dbMatchToFootballMatch(row);
    const kickoffKey = new Date(row.utc_date).toISOString();
    const shouldPin = kickoffCounts.get(kickoffKey) === 1;
    const result = await transaction(async (client) => createPollForMatch(client, match, chatId, { shouldPin }));
    if (result?.skipped) skipped.push(result);
    else if (result) created.push(result);
  }

  if (created.length > 0) {
    const lines = created.map((item) => `• ${item.match} — início ${formatKickoffBR(item.kickoff)}`);
    await sendText({
      chatId,
      text: [
        '🗳️ Enquetes abertas!',
        '',
        ...lines,
        '',
        '⛔ Os votos fecham automaticamente quando cada jogo começar.',
        '🎯 Para palpite de placar exato, envie: !palpite 2x1',
        created.some((item) => item.isKnockout) ? '🏆 Mata-mata: para escolher quem se classifica, envie: !classifica NomeDoTime' : null
      ].filter(Boolean).join('\n')
    });
  }

  return { checked: rows.length, created, skipped };
}

function formatStartedMatchNames(names) {
  if (!names || names.length === 0) return '• Ninguém ainda';
  return names.map((name) => `• ${name}`).join('\n');
}

const STARTED_MATCH_RANDOM_LINES = [
  '🍿 O jogo começou. A partir daqui, só Deus, a bola e a API sabem o que vai acontecer.',
  '🎲 Palpites encerrados. Agora é torcer, secar e fingir que entendia o jogo desde o começo.',
  '🧙‍♂️ A bola rolou. Os profetas do grupo agora serão julgados pelos 90 minutos.',
  '🫡 Votação fechada. Quem mandou 4x0 agora vai precisar sustentar a loucura.',
  '🧯 Começou o incêndio. Boa sorte aos confiantes e meus pêsames aos emocionados.',
  '📺 O jogo começou. Reclamações, choros e xingamentos à API só depois do apito final.',
  '⚖️ A mesa está posta. Agora vamos descobrir quem entende de bola e quem só fala bonito.',
  '🎭 Acabou a teoria. Agora é o campo que vai humilhar ou consagrar os especialistas.',
  '🧊 Palpites congelados. Qualquer arrependimento agora deve ser tratado com terapia.',
  '🚨 Bola rolando. A partir de agora, cada gol pode criar um gênio ou destruir uma reputação.'
];

function getRandomStartedMatchLine() {
  const index = Math.floor(Math.random() * STARTED_MATCH_RANDOM_LINES.length);
  return STARTED_MATCH_RANDOM_LINES[index];
}

function formatStartedMatchPrediction(match, prediction) {
  return `• ${prediction.user_name}: ${match.home_team} ${prediction.home_score} x ${prediction.away_score} ${match.away_team}`;
}

async function buildStartedMatchSummary(match, chatId) {
  const knockout = isKnockoutRaw(match.raw || {});

  const { rows: pollRows } = await query(
    `SELECT id
     FROM polls
     WHERE match_id = $1
       AND chat_id = $2
       AND status <> 'CANCELLED'
     ORDER BY created_at DESC
     LIMIT 1`,
    [match.id, chatId]
  );

  const header = [
    '🔴 Jogo começou!',
    '',
    `⚽ ${match.home_team} x ${match.away_team}`,
    `🕒 Início: ${formatKickoffBR(match.utc_date instanceof Date ? match.utc_date.toISOString() : match.utc_date)}`,
    '',
    '⛔ Votos e palpites encerrados. Agora é sentar, torcer e esperar o VAR da zoeira.'
  ];

  if (!pollRows.length) {
    return [
      ...header,
      '',
      '📭 Não encontrei enquete aberta para esse jogo.'
    ].join('\n');
  }

  const pollId = pollRows[0].id;

  const { rows: voteRows } = await query(
    `SELECT
       v.selected_result,
       COALESCE(NULLIF(u.name, ''), u.whatsapp_id) AS user_name
     FROM votes v
     JOIN users_whatsapp u ON u.id = v.user_id
     WHERE v.poll_id = $1
     ORDER BY u.name NULLS LAST, u.whatsapp_id`,
    [pollId]
  );

  const { rows: predictionRows } = await query(
    `SELECT
       COALESCE(NULLIF(u.name, ''), u.whatsapp_id) AS user_name,
       sp.home_score,
       sp.away_score
     FROM score_predictions sp
     JOIN users_whatsapp u ON u.id = sp.user_id
     WHERE sp.poll_id = $1
     ORDER BY u.name NULLS LAST, u.whatsapp_id`,
    [pollId]
  );

  const homeVotes = voteRows.filter((vote) => vote.selected_result === 'HOME').map((vote) => vote.user_name);
  const drawVotes = voteRows.filter((vote) => vote.selected_result === 'DRAW').map((vote) => vote.user_name);
  const awayVotes = voteRows.filter((vote) => vote.selected_result === 'AWAY').map((vote) => vote.user_name);

  const predictionLines = predictionRows.length
    ? predictionRows.map((prediction) => formatStartedMatchPrediction(match, prediction))
    : ['• Ninguém mandou placar exato ainda'];

  const mostPopularScore = (() => {
    if (!predictionRows.length) return null;
    const counts = new Map();
    for (const prediction of predictionRows) {
      const key = `${prediction.home_score}x${prediction.away_score}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    const [score, count] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    if (!score || count <= 1) return null;
    const [homeScore, awayScore] = score.split('x');
    return `📌 Placar mais apostado: ${match.home_team} ${homeScore} x ${awayScore} ${match.away_team} (${count} palpites)`;
  })();

  const lines = [
    ...header,
    '',
    '🗳️ Votos da enquete:',
    '',
    `🏠 ${match.home_team}:`,
    formatStartedMatchNames(homeVotes),
    '',
    '🤝 Empate:',
    formatStartedMatchNames(drawVotes),
    '',
    `✈️ ${match.away_team}:`,
    formatStartedMatchNames(awayVotes),
    '',
    knockout ? '🎯 Palpites de placar no tempo regular (90 min + prorrogação):' : '🎯 Palpites de placar:',
    ...predictionLines
  ];

  if (mostPopularScore) {
    lines.push('', mostPopularScore);
  }

  lines.push('', getRandomStartedMatchLine());

  return lines.join('\n');
}

export async function sendStartedMatchNotifications(chatId = env.waha.chatId) {
  // Aviso de início deve seguir o horário salvo no banco, não o status da API.
  // A API pode atrasar para mudar de TIMED/SCHEDULED para IN_PLAY/PAUSED.
  const { rows } = await query(
    `SELECT DISTINCT ON (m.id)
        m.id,
        m.home_team,
        m.away_team,
        m.utc_date,
        m.raw
     FROM matches m
     JOIN polls p ON p.match_id = m.id
      AND p.chat_id = $1
      AND p.status = 'OPEN'
      AND p.start_summary_sent_at IS NULL
     WHERE COALESCE(m.competition_code, '') <> 'TEST'
       AND m.started_notification_sent_at IS NULL
       AND m.utc_date <= now()
       AND m.utc_date >= now() - interval '2 hours'
     ORDER BY m.id, m.utc_date ASC
     LIMIT 10`,
    [chatId]
  );

  const sent = [];
  for (const match of rows) {
    if (env.polls?.unpinOnMatchStart) {
      try {
        const { rows: pollRows } = await query(
          `SELECT whatsapp_poll_id
           FROM polls
           WHERE match_id = $1
             AND chat_id = $2
             AND status <> 'CANCELLED'
           ORDER BY created_at DESC
           LIMIT 1`,
          [match.id, chatId]
        );
        const whatsappPollId = pollRows[0]?.whatsapp_poll_id;
        if (whatsappPollId) {
          await unpinMessage({ chatId, messageId: whatsappPollId });
          console.log('[poll unpin] enquete desafixada no início do jogo', { chatId, whatsappPollId });
        }
      } catch (error) {
        console.error('[poll unpin] não foi possível desafixar a enquete', {
          matchId: match.id,
          status: error?.response?.status,
          data: error?.response?.data,
          message: error?.message
        });
      }
    }

    const text = await buildStartedMatchSummary(match, chatId);
    await sendText({ chatId, text });
    await query('UPDATE matches SET started_notification_sent_at = now(), updated_at = now() WHERE id = $1', [match.id]);
    await query(
      `UPDATE polls
       SET start_summary_sent_at = COALESCE(start_summary_sent_at, now())
       WHERE match_id = $1
         AND chat_id = $2
         AND status = 'OPEN'`,
      [match.id, chatId]
    );
    sent.push(`${match.home_team} x ${match.away_team}`);
  }

  return { sent };
}


async function refreshMatchesForDuePolls(duePolls) {
  const localDates = Array.from(new Set(duePolls.map((item) => {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: env.timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    });
    return formatter.format(new Date(item.utc_date));
  })));

  const byExternalId = new Map();
  for (const date of localDates) {
    const matches = await getMatchesForLocalDate(date);
    for (const match of matches) {
      byExternalId.set(String(match.externalMatchId), match);
    }
  }
  return byExternalId;
}

async function refreshSingleMatchForRescore(poll) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: env.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  const localDate = formatter.format(new Date(poll.utc_date));
  const matches = await getMatchesForLocalDate(localDate);
  const updatedMatch = matches.find((match) => String(match.externalMatchId) === String(poll.external_match_id));

  if (!updatedMatch) {
    return {
      refreshed: false,
      localDate,
      reason: 'Jogo não retornou na sincronização da API para a data local.'
    };
  }

  await transaction(async (client) => {
    await upsertMatch(client, updatedMatch);
  });

  return {
    refreshed: true,
    localDate,
    status: updatedMatch.status,
    homeScore: updatedMatch.homeScore,
    awayScore: updatedMatch.awayScore,
    durationLabel: getDurationLabel(updatedMatch),
    qualificationWinner: isKnockoutMatch(updatedMatch) ? getQualificationWinner(updatedMatch) : null
  };
}

export async function scoreDueRealPolls({ onlyPollId = null, force = false } = {}) {
  const params = [];
  const filters = [
    `p.status = 'OPEN'`,
    `COALESCE(m.competition_code, '') <> 'TEST'`,
    `now() >= GREATEST(
       COALESCE(
         p.result_check_after,
         m.utc_date + CASE
           WHEN COALESCE(NULLIF(UPPER(m.raw->>'stage'), ''), 'GROUP_STAGE') <> 'GROUP_STAGE'
             THEN interval '180 minutes'
           ELSE interval '120 minutes'
         END
       ),
       m.utc_date + CASE
         WHEN COALESCE(NULLIF(UPPER(m.raw->>'stage'), ''), 'GROUP_STAGE') <> 'GROUP_STAGE'
           THEN interval '180 minutes'
         ELSE interval '120 minutes'
       END
     )`
  ];

  if (!force) {
    filters.push(`(p.last_result_check_at IS NULL OR p.last_result_check_at <= now() - interval '15 minutes')`);
  }

  if (onlyPollId !== null && onlyPollId !== undefined) {
    params.push(Number(onlyPollId));
    filters.push(`p.id = $${params.length}`);
  }

  const { rows: duePolls } = await query(
    `SELECT
       p.id AS poll_id,
       p.match_id,
       p.result_check_count,
       m.external_match_id,
       m.utc_date,
       m.home_team,
       m.away_team,
       m.raw
     FROM polls p
     JOIN matches m ON m.id = p.match_id
     WHERE ${filters.join('\n       AND ')}
     ORDER BY m.utc_date ASC`,
    params
  );

  if (duePolls.length === 0) return { checked: 0, scored: [] };

  const updatedMatchesById = await refreshMatchesForDuePolls(duePolls);
  const scored = [];

  for (const item of duePolls) {
    const updatedMatch = updatedMatchesById.get(String(item.external_match_id));

    if (!updatedMatch) {
      await query(
        `UPDATE polls
         SET last_result_check_at = now(), result_check_count = result_check_count + 1
         WHERE id = $1`,
        [item.poll_id]
      );
      continue;
    }

    const knockout = isKnockoutMatch(updatedMatch);
    const regularScore = knockout
      ? getRegularTimeScore(updatedMatch)
      : { homeScore: updatedMatch.homeScore, awayScore: updatedMatch.awayScore, source: 'fullTime' };
    const finalResult = getSimpleResult(regularScore.homeScore, regularScore.awayScore);
    const qualificationWinner = knockout ? getQualificationWinner(updatedMatch) : null;

    const cannotScoreYet =
      updatedMatch.status !== 'FINISHED'
      || !finalResult
      || (knockout && !qualificationWinner);

    if (cannotScoreYet) {
      await transaction(async (client) => {
        await upsertMatch(client, updatedMatch);
        await client.query(
          `UPDATE polls
           SET last_result_check_at = now(), result_check_count = result_check_count + 1
           WHERE id = $1`,
          [item.poll_id]
        );
      });
      continue;
    }

    const result = await transaction(async (client) => {
      const dbMatch = await upsertMatch(client, updatedMatch);
      const scoreResult = await scorePollInTransaction(client, {
        pollId: item.poll_id,
        matchId: dbMatch.id,
        finalResult,
        finalHomeScore: regularScore.homeScore,
        finalAwayScore: regularScore.awayScore,
        reasonPrefix: knockout ? 'Acertou tempo regular (90 min + prorrogação)' : 'Acertou',
        qualificationWinner
      });

      return {
        pollId: item.poll_id,
        match: `${updatedMatch.homeTeam} x ${updatedMatch.awayTeam}`,
        score: `${regularScore.homeScore} x ${regularScore.awayScore}`,
        result: finalResult,
        isKnockout: knockout,
        qualificationWinner,
        qualifiedTeam: qualificationWinner ? getQualifiedTeamName(qualificationWinner, updatedMatch.homeTeam, updatedMatch.awayTeam) : null,
        durationLabel: getDurationLabel(updatedMatch),
        penaltyScore: getPenaltyScore(updatedMatch) ? `${getPenaltyScore(updatedMatch).homeScore} x ${getPenaltyScore(updatedMatch).awayScore}` : null,
        votes: scoreResult.votes,
        winners: scoreResult.winners,
        exactScorePredictions: scoreResult.exactScorePredictions,
        exactScoreWinners: scoreResult.exactScoreWinners,
        exactScoreWinnersWithoutVote: scoreResult.exactScoreWinnersWithoutVote,
        qualificationPredictions: scoreResult.qualificationPredictions,
        qualificationWinners: scoreResult.qualificationWinners,
        reportDate: localISODateFromUTC(updatedMatch.utcDate, env.timezone)
      };
    });

    scored.push(result);
  }

  let rankingSent = false;
  let rankingSkippedReason = null;

  if (scored.length > 0) {
    for (const item of scored) {
      await sendText({ text: await formatScoredPollMessage(item) });
    }

    // O resumo diário automático não deve ser disparado logo após cada apuração.
    // Ele é responsabilidade exclusiva de sendAutomaticDailySummaryToChat(),
    // que roda após a meia-noite e espera jogos da madrugada, até 04:00,
    // serem apurados antes de enviar o fechamento do dia.
    if (shouldSkipAutomaticRankingBecauseWeeklySummary()) {
      rankingSkippedReason = 'Ranking automático suprimido porque o resumo semanal será enviado na janela de domingo/segunda.';
    } else {
      await sendRankingToChat();
      rankingSent = true;
    }
  }

  return { checked: duePolls.length, scored, rankingSent, rankingSkippedReason };
}

export async function createTestPoll({
  homeTeam = 'Time A',
  awayTeam = 'Time B',
  startsInMinutes = 60,
  finishesInMinutes = null,
  finalResult = 'HOME'
} = {}) {
  const startMinutes = Number(startsInMinutes || 60);
  const finishMinutes = finishesInMinutes === null || finishesInMinutes === undefined
    ? null
    : Number(finishesInMinutes);

  const kickoff = new Date(Date.now() + startMinutes * 60 * 1000);
  const finishAt = Number.isFinite(finishMinutes) ? new Date(Date.now() + finishMinutes * 60 * 1000) : null;
  const normalizedFinalResult = ['HOME', 'DRAW', 'AWAY'].includes(finalResult) ? finalResult : 'HOME';

  const match = {
    externalMatchId: `TEST-${Date.now()}`,
    competitionCode: 'TEST',
    competitionName: 'Teste manual',
    homeTeam,
    awayTeam,
    utcDate: kickoff.toISOString(),
    status: 'SCHEDULED',
    homeScore: null,
    awayScore: null,
    raw: {
      type: 'manual-test',
      createdAt: new Date().toISOString(),
      startsInMinutes: startMinutes,
      finishesInMinutes: Number.isFinite(finishMinutes) ? finishMinutes : null,
      finishAt: finishAt?.toISOString() || null,
      finalResult: normalizedFinalResult
    }
  };

  const created = await transaction(async (client) => createPollForMatch(client, match));
  await sendText({
    text: [
      'Enquete de teste criada.',
      '',
      `Votos serão aceitos até ${formatKickoffBR(kickoff.toISOString())}.`,
      finishAt ? `A apuração automática será feita a partir de ${formatKickoffBR(finishAt.toISOString())}.` : null,
      `Resultado de teste configurado: ${getResultLabel(normalizedFinalResult)}.`
    ].filter(Boolean).join('\n')
  });
  return created;
}

export async function createQuickTestPoll() {
  const result = await createTestPoll({
    homeTeam: 'Time A',
    awayTeam: 'Time B',
    startsInMinutes: 10,
    finishesInMinutes: 12,
    finalResult: 'HOME'
  });

  await sendText({
    text: [
      '🧪 Teste iniciado!',
      '',
      'A enquete fecha para votos quando o jogo iniciar, em aproximadamente 10 minutos.',
      'A apuração roda automaticamente em aproximadamente 12 minutos.',
      'Neste teste, o resultado correto será: Time A vence.',
      'Obs.: teste não soma pontos no ranking oficial; serve apenas para validar o fluxo.'
    ].join('\n')
  });

  return result;
}

function getVoterName(payload, vote) {
  return (
    vote.name ||
    vote.pushName ||
    vote.notifyName ||
    payload.sender?.pushName ||
    payload.sender?.name ||
    payload.contact?.pushName ||
    payload.contact?.name ||
    null
  );
}


export async function upsertUserName({ whatsappId, name, overwrite = false }) {
  if (!whatsappId) return { ignored: true, reason: 'whatsappId não informado' };

  const cleanedName = typeof name === 'string' ? name.trim().slice(0, 80) : null;

  const { rows } = await query(
    `INSERT INTO users_whatsapp (whatsapp_id, name, updated_at)
     VALUES ($1, $2, now())
     ON CONFLICT (whatsapp_id) DO UPDATE SET
       name = CASE
         WHEN $3 = true THEN EXCLUDED.name
         WHEN users_whatsapp.name IS NULL OR users_whatsapp.name = '' THEN COALESCE(EXCLUDED.name, users_whatsapp.name)
         ELSE users_whatsapp.name
       END,
       updated_at = now()
     RETURNING id, whatsapp_id, name, points`,
    [whatsappId, cleanedName, overwrite]
  );

  return { saved: true, user: rows[0] };
}

function formatMatchDateTime(value) {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: env.timezone,
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  }).format(new Date(value));
}

function formatMatchTime(value) {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: env.timezone,
    hour: '2-digit',
    minute: '2-digit'
  }).format(new Date(value));
}

function formatMatchScore(match) {
  const knockout = isKnockoutMatch(match);
  const score = knockout ? getConsideredMatchScore(match) : {
    homeScore: getNumberOrNull(match.homeScore ?? match.home_score),
    awayScore: getNumberOrNull(match.awayScore ?? match.away_score)
  };
  const hasScore = Number.isInteger(score.homeScore) && Number.isInteger(score.awayScore);
  const suffix = knockout ? formatKnockoutScoreSuffix(match) : '';
  return hasScore
    ? `${match.homeTeam} ${score.homeScore} x ${score.awayScore} ${match.awayTeam}${suffix}`
    : `${match.homeTeam} x ${match.awayTeam}`;
}

function isLiveStatus(status) {
  return ['IN_PLAY', 'PAUSED', 'LIVE'].includes(String(status || '').toUpperCase());
}

function isFinishedStatus(status) {
  return ['FINISHED', 'AWARDED'].includes(String(status || '').toUpperCase());
}

function isScheduledStatus(status) {
  return ['SCHEDULED', 'TIMED', 'POSTPONED'].includes(String(status || '').toUpperCase());
}

function formatMatchStatusLabel(status) {
  const value = String(status || '').toUpperCase();
  const labels = {
    SCHEDULED: 'Agendado',
    TIMED: 'Agendado',
    IN_PLAY: 'Em andamento',
    LIVE: 'Em andamento',
    PAUSED: 'Intervalo',
    FINISHED: 'Encerrado',
    AWARDED: 'Encerrado',
    POSTPONED: 'Adiado',
    SUSPENDED: 'Suspenso',
    CANCELLED: 'Cancelado'
  };
  return labels[value] || (status || 'Desconhecido');
}

function formatPollStatusLabel(status) {
  const value = String(status || '').toUpperCase();
  const labels = {
    OPEN: 'Aberto',
    SCORED: 'Apurado',
    CANCELLED: 'Cancelado'
  };
  return labels[value] || (status || 'Desconhecido');
}

function formatMatchLine(match, index) {
  const time = formatMatchTime(match.utcDate);
  const competition = match.competitionName ? ` (${match.competitionName})` : '';
  const status = match.status && !['SCHEDULED', 'TIMED'].includes(String(match.status).toUpperCase()) ? ` — ${formatMatchStatusLabel(match.status)}` : '';
  return `${index}. ${time} — ${formatMatchScore(match)}${competition}${status}`;
}

function pushMatchSection(lines, title, matches, emptyMessage) {
  lines.push(title);
  if (!matches || matches.length === 0) {
    lines.push(emptyMessage);
    return;
  }
  matches.forEach((match, index) => lines.push(formatMatchLine(match, index + 1)));
}

export function formatGamesMessage({ today, tomorrow, todayMatches, firstTomorrowMatch, tomorrowMatchesCount }) {
  const lines = ['⚽ Jogos da Copa', '', `📅 Hoje (${today})`];

  if (!todayMatches || todayMatches.length === 0) {
    lines.push('Nenhum jogo encontrado para hoje nas competições configuradas.');
  } else {
    const finished = todayMatches.filter((match) => isFinishedStatus(match.status));
    const live = todayMatches.filter((match) => isLiveStatus(match.status));
    const upcoming = todayMatches.filter((match) => !isFinishedStatus(match.status) && !isLiveStatus(match.status));

    if (finished.length) {
      lines.push('', '✅ Finalizados:');
      finished.forEach((match, index) => lines.push(formatMatchLine(match, index + 1)));
    }

    if (live.length) {
      lines.push('', '🔴 Em andamento:');
      live.forEach((match, index) => lines.push(formatMatchLine(match, index + 1)));
    }

    if (upcoming.length) {
      lines.push('', '⏳ Próximos:');
      upcoming.forEach((match, index) => lines.push(formatMatchLine(match, index + 1)));
    }
  }

  lines.push('', `📅 Primeiro jogo de amanhã (${tomorrow})`);
  if (!firstTomorrowMatch) {
    lines.push('Nenhum jogo encontrado para amanhã nas competições configuradas.');
  } else {
    lines.push(formatMatchLine(firstTomorrowMatch, 1));
    if (tomorrowMatchesCount > 1) {
      lines.push(`Obs.: há mais ${tomorrowMatchesCount - 1} jogo(s) amanhã, mas estou mostrando apenas o primeiro.`);
    }
  }

  lines.push('', '🗳️ Enquetes abrem automaticamente 1h antes de cada jogo.');
  return lines.join('\n');
}

export async function sendGamesToChat(chatId = env.waha.chatId) {
  const result = await getTodayMatchesAndFirstTomorrow();
  const text = formatGamesMessage(result);
  await sendText({ chatId, text });
  return { sent: true, ...result };
}

function normalizeGroupInput(value = '') {
  const cleaned = String(value || '')
    .trim()
    .toUpperCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[._-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Aceita: A, Grupo A, Group A, GROUP_A, GROUP-A, GROUPA.
  const match = cleaned.match(/^(?:GRUPO|GROUP)?\s*([A-L])$/) || cleaned.match(/([A-L])$/);
  if (!match) return null;
  return `GROUP_${match[1]}`;
}

function getGroupLabel(groupKey = '') {
  const letter = String(groupKey || '').replace(/^GROUP_/, '');
  return letter ? `Grupo ${letter}` : 'Grupo';
}

function resultFromScore(homeScore, awayScore) {
  if (homeScore === null || homeScore === undefined || awayScore === null || awayScore === undefined) return null;
  const h = Number(homeScore);
  const a = Number(awayScore);
  if (!Number.isFinite(h) || !Number.isFinite(a)) return null;
  if (h > a) return 'HOME';
  if (h < a) return 'AWAY';
  return 'DRAW';
}

function emptyStanding(teamName) {
  return {
    teamName,
    playedGames: 0,
    won: 0,
    draw: 0,
    lost: 0,
    goalsFor: 0,
    goalsAgainst: 0,
    goalDifference: 0,
    points: 0
  };
}

async function getLocalGroupStanding(groupKey) {
  const { rows: allRows } = await query(
    `SELECT home_team, away_team, home_score, away_score, status, result, utc_date, raw->>'group' AS group_name
       FROM matches
      WHERE raw ? 'group'
      ORDER BY utc_date ASC`
  );

  const rows = allRows.filter((match) => normalizeGroupInput(match.group_name) === groupKey);
  const table = new Map();
  const ensure = (name) => {
    if (!table.has(name)) table.set(name, emptyStanding(name));
    return table.get(name);
  };

  for (const match of rows) {
    const home = ensure(match.home_team);
    const away = ensure(match.away_team);
    const matchResult = match.result || resultFromScore(match.home_score, match.away_score);
    const finished = isFinishedStatus(match.status) && matchResult;

    if (!finished) continue;

    const hs = Number(match.home_score || 0);
    const as = Number(match.away_score || 0);

    home.playedGames += 1;
    away.playedGames += 1;

    home.goalsFor += hs;
    home.goalsAgainst += as;
    away.goalsFor += as;
    away.goalsAgainst += hs;

    if (matchResult === 'HOME') {
      home.won += 1;
      home.points += 3;
      away.lost += 1;
    } else if (matchResult === 'AWAY') {
      away.won += 1;
      away.points += 3;
      home.lost += 1;
    } else {
      home.draw += 1;
      away.draw += 1;
      home.points += 1;
      away.points += 1;
    }
  }

  const standings = Array.from(table.values()).map((row) => ({
    ...row,
    goalDifference: row.goalsFor - row.goalsAgainst
  }));

  standings.sort((a, b) =>
    b.points - a.points ||
    b.goalDifference - a.goalDifference ||
    b.goalsFor - a.goalsFor ||
    a.teamName.localeCompare(b.teamName, 'pt-BR')
  );

  return standings.map((row, index) => ({ ...row, position: index + 1 }));
}

function formatGroupStanding(groupKey, table, source = '') {
  const lines = [`🏆 ${getGroupLabel(groupKey)}`, ''];

  table.forEach((row) => {
    const gd = Number(row.goalDifference || 0);
    const gdText = gd > 0 ? `+${gd}` : String(gd);
    lines.push(`${row.position}. ${row.teamName} — ${row.points} pts | J:${row.playedGames} V:${row.won} E:${row.draw} D:${row.lost} | GP:${row.goalsFor || 0} GC:${row.goalsAgainst || 0} SG ${gdText}`);
  });

  if (source) {
    lines.push('', source);
  }

  return lines.join('\n');
}

export async function getGroupStandingsMessage(groupInput = '') {
  const groupKey = normalizeGroupInput(groupInput);
  if (!groupKey) {
    return 'Use assim: !grupo C';
  }

  try {
    const standings = await getCompetitionStandings(env.footballData.primaryCompetition);
    const groupStanding = standings.find((item) => item.group && normalizeGroupInput(item.group) === groupKey);

    if (groupStanding?.table?.length) {
      const table = groupStanding.table.map((row) => ({
        position: row.position,
        teamName: row.teamName,
        points: row.points,
        playedGames: row.playedGames,
        won: row.won,
        draw: row.draw,
        lost: row.lost,
        goalsFor: row.goalsFor,
        goalsAgainst: row.goalsAgainst,
        goalDifference: row.goalDifference
      }));
      return formatGroupStanding(groupKey, table);
    }
  } catch (error) {
    console.warn('[!grupo] Falha ao consultar standings da API, usando banco local', {
      status: error?.response?.status,
      message: error?.response?.data?.message || error?.message
    });
  }

  const localTable = await getLocalGroupStanding(groupKey);
  if (!localTable.length) {
    return `Não encontrei jogos salvos para o ${getGroupLabel(groupKey)}.`;
  }

  return formatGroupStanding(groupKey, localTable, 'ℹ️ Classificação calculada pelos jogos já salvos no bot.');
}

export async function sendGroupStandingsToChat(chatId = env.waha.chatId, groupInput = '') {
  const text = await getGroupStandingsMessage(groupInput);
  await sendText({ chatId, text });
  return { sent: true, groupInput };
}

function isBrazilTeamName(value = '') {
  const key = normalizeTeamKey(value);
  return key === 'brasil' || key === 'brazil';
}

export async function getBrazilInfoMessage() {
  const today = todayISODate(env.timezone);
  const dateTo = new Date();
  dateTo.setDate(dateTo.getDate() + 14);
  const dateToISO = new Intl.DateTimeFormat('en-CA', {
    timeZone: env.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(dateTo);

  const matches = await getMatchesByDateRange(today, dateToISO);
  const brazilMatches = matches
    .filter((match) => isBrazilTeamName(match.homeTeam) || isBrazilTeamName(match.awayTeam))
    .sort((a, b) => new Date(a.utcDate) - new Date(b.utcDate));

  const now = Date.now();
  const currentOrNext = brazilMatches.find((match) => !isFinishedStatus(match.status) && new Date(match.utcDate).getTime() + 3 * 60 * 60 * 1000 >= now);
  const last = [...brazilMatches].reverse().find((match) => isFinishedStatus(match.status));

  const lines = ['🇧🇷 Brasil na Copa', ''];

  if (currentOrNext) {
    const isToday = new Intl.DateTimeFormat('en-CA', { timeZone: env.timezone }).format(new Date(currentOrNext.utcDate)) === today;
    lines.push(isToday ? 'HOJE TEM BRASIL CARALHO 🇧🇷⚽️🎉' : 'Próximo jogo do Brasil:');
    lines.push(`⚽ ${formatMatchScore(currentOrNext)}`);
    lines.push(`🕒 ${formatMatchDateTime(currentOrNext.utcDate)}`);
    if (currentOrNext.competitionName) lines.push(`🏆 ${currentOrNext.competitionName}`);
  } else {
    lines.push('Não encontrei próximo jogo do Brasil na janela consultada.');
  }

  if (last) {
    lines.push('', 'Último jogo:');
    lines.push(`✅ ${formatMatchScore(last)}`);
    lines.push(`🕒 ${formatMatchDateTime(last.utcDate)}`);
  }

  return lines.join('\n');
}

export async function sendBrazilInfoToChat(chatId = env.waha.chatId) {
  const text = await getBrazilInfoMessage();
  await sendText({ chatId, text });
  return { sent: true };
}

export async function getScorersMessage(limit = 10) {
  const competitionCode = env.footballData.primaryCompetition;
  const scorers = await getCompetitionScorers(competitionCode, limit);
  const lines = ['🎯 Artilheiros', `🏆 Competição: ${competitionCode}`, ''];

  if (!scorers.length) {
    lines.push('Ainda não encontrei artilheiros na API.');
    return lines.join('\n');
  }

  scorers.slice(0, limit).forEach((item, index) => {
    const goalText = Number(item.goals) === 1 ? '1 gol' : `${item.goals} gols`;
    lines.push(`${index + 1}. ${item.playerName} (${item.teamName}) — ${goalText}`);
  });

  lines.push('', '🔮 Quer apostar no artilheiro? Use: !artilheiro Nome do Jogador');
  return lines.join('\n');
}

export async function sendScorersToChat(chatId = env.waha.chatId) {
  const text = await getScorersMessage(10);
  await sendText({ chatId, text });
  return { sent: true };
}

export async function createNextMatchPoll(chatId = env.waha.chatId) {
  const match = await getNextMatch();

  if (!match) {
    await sendText({
      chatId,
      text: 'Não encontrei próximo jogo disponível nas competições configuradas.'
    });
    return { created: false, reason: 'Nenhum próximo jogo encontrado' };
  }

  const result = await transaction(async (client) => createPollForMatch(client, match, chatId));

  if (result?.skipped) {
    await sendText({
      chatId,
      text: [
        'Já existe uma enquete aberta para o próximo jogo:',
        '',
        `⚽ ${match.homeTeam} x ${match.awayTeam}`,
        `🕒 Início: ${formatKickoffBR(match.utcDate)}`,
        '',
        'Os votos continuam sendo aceitos somente até o jogo começar.'
      ].join('\n')
    });
    return { created: false, skipped: true, match, result };
  }

  await sendText({
    chatId,
    text: [
      '✅ Enquete criada para o próximo jogo!',
      '',
      `⚽ ${match.homeTeam} x ${match.awayTeam}`,
      `🏆 ${match.competitionName || match.competitionCode || 'Competição'}`,
      `🕒 Início: ${formatKickoffBR(match.utcDate)}`,
      '',
      '⛔ Os votos serão encerrados automaticamente quando o jogo começar.',
      '🏁 A pontuação será contabilizada quando a API marcar o jogo como FINISHED.'
    ].join('\n')
  });

  return { created: true, match, result };
}


function parseExactScore(text) {
  const match = String(text || '').match(/^\s*(?:!palpite|\/palpite)\s+(?:(\d+)\s+)?(\d{1,2})\s*(?:x|-|:)\s*(\d{1,2})\s*$/i);
  if (!match) return null;
  return {
    pollIndex: match[1] ? Number(match[1]) : null,
    homeScore: Number(match[2]),
    awayScore: Number(match[3])
  };
}

export async function registerExactScorePrediction({ chatId = env.waha.chatId, whatsappId, name, text }) {
  if (!whatsappId) {
    return { saved: false, reason: 'Não consegui identificar quem enviou a mensagem.' };
  }

  const parsed = parseExactScore(text);
  if (!parsed) {
    return {
      saved: false,
      reason: 'Formato inválido. Use assim: !palpite 2x1'
    };
  }

  const predictionMs = Date.now();
  const predictionTimestampSeconds = Math.floor(predictionMs / 1000);

  return transaction(async (client) => {
    const pollResult = await client.query(
      `SELECT
         p.id AS poll_id,
         p.match_id,
         m.home_team,
         m.away_team,
         m.utc_date
       FROM polls p
       JOIN matches m ON m.id = p.match_id
       WHERE p.chat_id = $1
         AND p.status = 'OPEN'
         AND m.utc_date > now()
         AND COALESCE(m.competition_code, '') <> 'TEST'
       ORDER BY m.utc_date ASC, m.id ASC`,
      [chatId]
    );

    if (pollResult.rowCount === 0) {
      return {
        saved: false,
        reason: 'Não existe enquete aberta para jogo futuro neste momento.'
      };
    }

    let activePoll;
    if (parsed.pollIndex) {
      activePoll = pollResult.rows[parsed.pollIndex - 1];
      if (!activePoll) {
        return {
          saved: false,
          reason: `Não encontrei a enquete número ${parsed.pollIndex}. Envie !palpite para ver o formato correto.`
        };
      }
    } else if (pollResult.rowCount > 1) {
      const options = pollResult.rows.map((row, index) =>
        `${index + 1}. ${row.home_team} x ${row.away_team} — ${formatKickoffBR(row.utc_date)}`
      );
      return {
        saved: false,
        reason: [
          'Há mais de uma enquete aberta. Informe o número do jogo no comando.',
          '',
          ...options,
          '',
          'Exemplo: !palpite 1 2x1'
        ].join('\n')
      };
    } else {
      activePoll = pollResult.rows[0];
    }
    const kickoffMs = new Date(activePoll.utc_date).getTime();

    if (predictionMs >= kickoffMs) {
      return {
        saved: false,
        reason: 'O jogo já começou. Palpites de placar não podem mais ser enviados ou alterados.'
      };
    }

    const userResult = await client.query(
      `INSERT INTO users_whatsapp (whatsapp_id, name, updated_at)
       VALUES ($1, $2, now())
       ON CONFLICT (whatsapp_id) DO UPDATE SET
         name = CASE
           WHEN users_whatsapp.name IS NULL OR users_whatsapp.name = '' THEN COALESCE(EXCLUDED.name, users_whatsapp.name)
           ELSE users_whatsapp.name
         END,
         updated_at = now()
       RETURNING id, COALESCE(name, whatsapp_id) AS name`,
      [whatsappId, name]
    );

    const user = userResult.rows[0];

    const predictedResult = resultFromScore(parsed.homeScore, parsed.awayScore);

    const existingVoteResult = await client.query(
      `SELECT selected_result, selected_option
       FROM votes
       WHERE poll_id = $1 AND user_id = $2`,
      [activePoll.poll_id, user.id]
    );

    if (existingVoteResult.rowCount > 0) {
      const existingVote = existingVoteResult.rows[0];

      if (existingVote.selected_result !== predictedResult) {
        return {
          saved: false,
          reason: [
            'Seu palpite de placar não bate com seu voto na enquete.',
            '',
            `🗳️ Seu voto: ${getBetResultLabel(existingVote.selected_result, activePoll.home_team, activePoll.away_team)}`,
            `🎯 Seu palpite: ${parsed.homeScore} x ${parsed.awayScore} (${getBetResultLabel(predictedResult, activePoll.home_team, activePoll.away_team)})`,
            '',
            'Ajuste o placar para bater com seu voto, ou altere seu voto na enquete antes do jogo começar.'
          ].join('\n')
        };
      }
    }

    const predictionResult = await client.query(
      `INSERT INTO score_predictions (
         poll_id, match_id, user_id, home_score, away_score, prediction_timestamp, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,now())
       ON CONFLICT (poll_id, user_id) DO UPDATE SET
         home_score = CASE WHEN EXCLUDED.prediction_timestamp >= score_predictions.prediction_timestamp THEN EXCLUDED.home_score ELSE score_predictions.home_score END,
         away_score = CASE WHEN EXCLUDED.prediction_timestamp >= score_predictions.prediction_timestamp THEN EXCLUDED.away_score ELSE score_predictions.away_score END,
         prediction_timestamp = GREATEST(score_predictions.prediction_timestamp, EXCLUDED.prediction_timestamp),
         updated_at = CASE WHEN EXCLUDED.prediction_timestamp >= score_predictions.prediction_timestamp THEN now() ELSE score_predictions.updated_at END
       RETURNING *`,
      [activePoll.poll_id, activePoll.match_id, user.id, parsed.homeScore, parsed.awayScore, predictionTimestampSeconds]
    );

    return {
      saved: true,
      pollId: activePoll.poll_id,
      matchId: activePoll.match_id,
      match: `${activePoll.home_team} x ${activePoll.away_team}`,
      kickoff: activePoll.utc_date,
      userName: user.name,
      homeScore: predictionResult.rows[0].home_score,
      awayScore: predictionResult.rows[0].away_score
    };
  });
}


function parseQualificationPrediction(text) {
  const match = String(text || '').match(/^\s*(?:!classifica|\/classifica|!classificado|\/classificado|!passa|\/passa|!avanca|\/avanca|!avança|\/avança)\s+(.+)$/i);
  if (!match) return null;

  let rest = match[1].trim();
  let pollIndex = null;
  const indexMatch = rest.match(/^(\d+)\s+(.+)$/);
  if (indexMatch) {
    pollIndex = Number(indexMatch[1]);
    rest = indexMatch[2].trim();
  }

  return { pollIndex, teamText: rest };
}

function resolveQualificationPick(teamText, homeTeam, awayTeam) {
  const normalized = normalizeTextForCommand(teamText);
  const home = normalizeTextForCommand(homeTeam);
  const away = normalizeTextForCommand(awayTeam);

  if (!normalized) return null;
  if (normalized === home || home.includes(normalized) || normalized.includes(home)) return 'HOME';
  if (normalized === away || away.includes(normalized) || normalized.includes(away)) return 'AWAY';

  return null;
}

export async function registerQualificationPrediction({ chatId = env.waha.chatId, whatsappId, name, text }) {
  if (!whatsappId) {
    return { saved: false, reason: 'Não consegui identificar quem enviou a mensagem.' };
  }

  const parsed = parseQualificationPrediction(text);
  if (!parsed) {
    return {
      saved: false,
      reason: 'Formato inválido. Use assim: !classifica Brasil'
    };
  }

  const predictionMs = Date.now();
  const predictionTimestampSeconds = Math.floor(predictionMs / 1000);

  return transaction(async (client) => {
    const pollResult = await client.query(
      `SELECT
         p.id AS poll_id,
         p.match_id,
         m.home_team,
         m.away_team,
         m.utc_date,
         m.raw
       FROM polls p
       JOIN matches m ON m.id = p.match_id
       WHERE p.chat_id = $1
         AND p.status = 'OPEN'
         AND m.utc_date > now()
         AND COALESCE(m.competition_code, '') <> 'TEST'
         AND COALESCE(m.raw->>'stage', 'GROUP_STAGE') <> 'GROUP_STAGE'
       ORDER BY m.utc_date ASC, m.id ASC`,
      [chatId]
    );

    if (pollResult.rowCount === 0) {
      return {
        saved: false,
        reason: 'Não existe jogo de mata-mata com enquete aberta neste momento.'
      };
    }

    let activePoll;
    if (parsed.pollIndex) {
      activePoll = pollResult.rows[parsed.pollIndex - 1];
      if (!activePoll) {
        return {
          saved: false,
          reason: `Não encontrei a enquete de mata-mata número ${parsed.pollIndex}.`
        };
      }
    } else if (pollResult.rowCount > 1) {
      const options = pollResult.rows.map((row, index) =>
        `${index + 1}. ${row.home_team} x ${row.away_team} — ${formatKickoffBR(row.utc_date)}`
      );
      return {
        saved: false,
        reason: [
          'Há mais de uma enquete de mata-mata aberta. Informe o número do jogo no comando.',
          '',
          ...options,
          '',
          `Exemplo: !classifica 1 ${pollResult.rows[0].home_team}`
        ].join('\n')
      };
    } else {
      activePoll = pollResult.rows[0];
    }

    const kickoffMs = new Date(activePoll.utc_date).getTime();
    if (predictionMs >= kickoffMs) {
      return {
        saved: false,
        reason: 'O jogo já começou. Palpite de classificado não pode mais ser enviado ou alterado.'
      };
    }

    const qualifiedResult = resolveQualificationPick(parsed.teamText, activePoll.home_team, activePoll.away_team);
    if (!qualifiedResult) {
      return {
        saved: false,
        reason: `Não entendi o time classificado. Use ${activePoll.home_team} ou ${activePoll.away_team}.`
      };
    }

    const userResult = await client.query(
      `INSERT INTO users_whatsapp (whatsapp_id, name, updated_at)
       VALUES ($1, $2, now())
       ON CONFLICT (whatsapp_id) DO UPDATE SET
         name = CASE
           WHEN users_whatsapp.name IS NULL OR users_whatsapp.name = '' THEN COALESCE(EXCLUDED.name, users_whatsapp.name)
           ELSE users_whatsapp.name
         END,
         updated_at = now()
       RETURNING id, COALESCE(name, whatsapp_id) AS name`,
      [whatsappId, name]
    );

    const user = userResult.rows[0];

    const existingVoteResult = await client.query(
      `SELECT selected_result
       FROM votes
       WHERE poll_id = $1
         AND user_id = $2
       LIMIT 1`,
      [activePoll.poll_id, user.id]
    );

    const existingVote = existingVoteResult.rows[0]?.selected_result;
    if (existingVote === 'HOME' || existingVote === 'AWAY') {
      const impliedTeam = getQualifiedTeamName(existingVote, activePoll.home_team, activePoll.away_team);
      return {
        saved: false,
        reason: [
          `Você já votou que ${impliedTeam} vence no tempo regular (90 min + prorrogação).`,
          '',
          `No mata-mata, isso já deixa subentendido que ${impliedTeam} se classifica.`,
          'Use !classifica apenas quando seu voto na enquete for Empate.'
        ].join('\n')
      };
    }

    const predictionResult = await client.query(
      `INSERT INTO qualification_predictions (
         poll_id, match_id, user_id, qualified_result, prediction_timestamp, updated_at
       ) VALUES ($1,$2,$3,$4,$5,now())
       ON CONFLICT (poll_id, user_id) DO UPDATE SET
         qualified_result = CASE WHEN EXCLUDED.prediction_timestamp >= qualification_predictions.prediction_timestamp THEN EXCLUDED.qualified_result ELSE qualification_predictions.qualified_result END,
         prediction_timestamp = GREATEST(qualification_predictions.prediction_timestamp, EXCLUDED.prediction_timestamp),
         updated_at = CASE WHEN EXCLUDED.prediction_timestamp >= qualification_predictions.prediction_timestamp THEN now() ELSE qualification_predictions.updated_at END
       RETURNING *`,
      [activePoll.poll_id, activePoll.match_id, user.id, qualifiedResult, predictionTimestampSeconds]
    );

    return {
      saved: true,
      pollId: activePoll.poll_id,
      matchId: activePoll.match_id,
      match: `${activePoll.home_team} x ${activePoll.away_team}`,
      kickoff: activePoll.utc_date,
      userName: user.name,
      qualifiedResult: predictionResult.rows[0].qualified_result,
      qualifiedTeam: getQualifiedTeamName(predictionResult.rows[0].qualified_result, activePoll.home_team, activePoll.away_team)
    };
  });
}

export async function registerPollVote(event) {
  const payload = event.payload || {};
  const vote = payload.vote || payload || {};
  const poll = payload.poll || payload.pollMessage || {};

  if (event.event === 'poll.vote.failed') {
    console.log('[WAHA poll.vote.failed]', JSON.stringify(payload, null, 2));
    return { ignored: true, reason: 'WAHA não conseguiu descriptografar o voto', pollId: normalizeWahaMessageId(poll.id || payload.pollId || payload.pollMessageId) };
  }

  const whatsappPollId = normalizeWahaMessageId(
    poll.id ||
    poll.messageId ||
    payload.pollId ||
    payload.pollMessageId ||
    payload.parentMessageId ||
    payload.messageId
  );

  const voterWhatsappId = getFirstDefined(
    vote.from,
    vote.voter,
    vote.sender,
    vote.author,
    payload.from,
    payload.author,
    payload.sender?.id,
    payload.sender?._serialized
  );

  const selectedOption = getFirstDefined(
    Array.isArray(vote.selectedOptions) ? vote.selectedOptions[0] : undefined,
    Array.isArray(payload.selectedOptions) ? payload.selectedOptions[0] : undefined,
    vote.selectedOption,
    payload.selectedOption,
    vote.option,
    payload.option
  );

  const voteMs = normalizeWahaTimestampToMs(getFirstDefined(
    vote.timestampMs,
    vote.timestamp,
    payload.timestampMs,
    payload.timestamp,
    payload._data?.t,
    Date.now()
  ));

  const voteTimestampSeconds = voteMs ? Math.floor(voteMs / 1000) : null;
  const voterName = getVoterName(payload, vote);

  if (!whatsappPollId || !voterWhatsappId || !selectedOption || !voteTimestampSeconds) {
    return {
      ignored: true,
      reason: 'Payload de voto incompleto',
      debug: {
        whatsappPollId,
        voterWhatsappId,
        selectedOption,
        voteTimestampSeconds,
        payloadKeys: Object.keys(payload || {})
      }
    };
  }

  return transaction(async (client) => {
    const pollResult = await client.query(
      `SELECT p.id, p.status, p.whatsapp_poll_id, m.utc_date, m.home_team, m.away_team
       FROM polls p
       JOIN matches m ON m.id = p.match_id
       WHERE p.whatsapp_poll_id = $1 AND p.status = $2`,
      [whatsappPollId, 'OPEN']
    );

    if (pollResult.rowCount === 0) {
      return { ignored: true, reason: 'Enquete não encontrada ou não está aberta', whatsappPollId };
    }

    const dbPoll = pollResult.rows[0];
    const kickoffMs = new Date(dbPoll.utc_date).getTime();

    if (voteMs >= kickoffMs) {
      return {
        ignored: true,
        reason: 'Voto ignorado porque foi feito ou alterado depois do horário de início do jogo',
        whatsappPollId,
        votedAt: new Date(voteMs).toISOString(),
        kickoff: new Date(kickoffMs).toISOString()
      };
    }

    const pollId = dbPoll.id;

    const optionResult = await client.query(
      'SELECT result_value FROM poll_options WHERE poll_id = $1 AND option_text = $2',
      [pollId, selectedOption]
    );

    if (optionResult.rowCount === 0) {
      return { ignored: true, reason: 'Opção não pertence à enquete', selectedOption };
    }

    const userResult = await client.query(
      `INSERT INTO users_whatsapp (whatsapp_id, name, updated_at)
       VALUES ($1, $2, now())
       ON CONFLICT (whatsapp_id) DO UPDATE SET
         name = CASE
           WHEN users_whatsapp.name IS NULL OR users_whatsapp.name = '' THEN COALESCE(EXCLUDED.name, users_whatsapp.name)
           ELSE users_whatsapp.name
         END,
         updated_at = now()
       RETURNING id`,
      [voterWhatsappId, voterName]
    );

    const userId = userResult.rows[0].id;
    const selectedResult = optionResult.rows[0].result_value;

    const existingVoteResult = await client.query(
      `SELECT selected_result
       FROM votes
       WHERE poll_id = $1 AND user_id = $2`,
      [pollId, userId]
    );
    const previousSelectedResult = existingVoteResult.rowCount > 0 ? existingVoteResult.rows[0].selected_result : null;
    const voteChanged = previousSelectedResult && previousSelectedResult !== selectedResult;

    const existingPredictionResult = await client.query(
      `SELECT home_score, away_score
       FROM score_predictions
       WHERE poll_id = $1 AND user_id = $2`,
      [pollId, userId]
    );

    let removedPrediction = null;

    if (existingPredictionResult.rowCount > 0) {
      const existingPrediction = existingPredictionResult.rows[0];
      const predictedResult = resultFromScore(existingPrediction.home_score, existingPrediction.away_score);

      if (predictedResult !== selectedResult) {
        removedPrediction = {
          homeScore: existingPrediction.home_score,
          awayScore: existingPrediction.away_score,
          predictedResult
        };

        await client.query(
          `DELETE FROM score_predictions
           WHERE poll_id = $1 AND user_id = $2`,
          [pollId, userId]
        );
      }
    }

    let removedQualificationPrediction = false;
    if (voteChanged) {
      const deletedQualification = await client.query(
        `DELETE FROM qualification_predictions
         WHERE poll_id = $1 AND user_id = $2`,
        [pollId, userId]
      );
      removedQualificationPrediction = deletedQualification.rowCount > 0;
    }

    const voteResult = await client.query(
      `INSERT INTO votes (
        poll_id, user_id, selected_option, selected_result, waha_vote_id, vote_timestamp, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,now())
      ON CONFLICT (poll_id, user_id) DO UPDATE SET
        selected_option = CASE WHEN EXCLUDED.vote_timestamp >= votes.vote_timestamp THEN EXCLUDED.selected_option ELSE votes.selected_option END,
        selected_result = CASE WHEN EXCLUDED.vote_timestamp >= votes.vote_timestamp THEN EXCLUDED.selected_result ELSE votes.selected_result END,
        waha_vote_id = CASE WHEN EXCLUDED.vote_timestamp >= votes.vote_timestamp THEN EXCLUDED.waha_vote_id ELSE votes.waha_vote_id END,
        vote_timestamp = GREATEST(votes.vote_timestamp, EXCLUDED.vote_timestamp),
        updated_at = CASE WHEN EXCLUDED.vote_timestamp >= votes.vote_timestamp THEN now() ELSE votes.updated_at END
      RETURNING *`,
      [pollId, userId, selectedOption, selectedResult, vote.id || payload.id || null, voteTimestampSeconds]
    );

    if (removedPrediction) {
      try {
        const lines = [
          '⚠️ Voto alterado na enquete.',
          '',
          `👤 Participante: ${voterName || voterWhatsappId}`,
          `⚽ Jogo: ${dbPoll.home_team} x ${dbPoll.away_team}`,
          `🗳️ Novo voto: ${getBetResultLabel(selectedResult, dbPoll.home_team, dbPoll.away_team)}`,
          `🎯 Palpite anterior removido: ${removedPrediction.homeScore} x ${removedPrediction.awayScore}`,
          '',
          'Envie o palpite novamente para ele valer com o novo voto.'
        ];

        if (removedQualificationPrediction) {
          lines.splice(lines.length - 2, 0, '🏆 Palpite de classificado anterior também foi removido.');
        }

        await sendText({
          chatId: env.waha.chatId,
          text: lines.join('\n')
        });
      } catch (error) {
        console.error('[registerPollVote] Não foi possível avisar sobre palpite removido após alteração de voto.', {
          message: error?.message,
          pollId,
          userId,
          voterWhatsappId
        });
      }
    }

    return {
      saved: true,
      pollId,
      whatsappPollId,
      voterWhatsappId,
      selectedOption,
      selectedResult,
      votedAt: new Date(voteMs).toISOString(),
      kickoff: new Date(kickoffMs).toISOString(),
      removedPrediction,
      removedQualificationPrediction,
      vote: voteResult.rows[0]
    };
  });
}

async function scorePollInTransaction(client, {
  pollId,
  matchId,
  finalResult,
  finalHomeScore = null,
  finalAwayScore = null,
  reasonPrefix = 'Acertou',
  resultPoints = 1,
  exactScorePoints = 1,
  resultScoreType = 'RESULT',
  exactScoreType = 'EXACT_SCORE',
  qualificationWinner = null,
  qualificationPoints = 1,
  qualificationScoreType = 'QUALIFIER'
}) {
  const { rows: votes } = await client.query(
    'SELECT id, user_id, selected_result FROM votes WHERE poll_id = $1',
    [pollId]
  );

  const winners = votes.filter((vote) => vote.selected_result === finalResult);

  for (const winner of winners) {
    const insertScore = await client.query(
      `INSERT INTO scores (user_id, match_id, poll_id, points, reason, score_type)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (user_id, match_id, poll_id, score_type) DO NOTHING
       RETURNING points`,
      [winner.user_id, matchId, pollId, resultPoints, `${reasonPrefix}: ${finalResult}`, resultScoreType]
    );

    if (insertScore.rowCount > 0 && resultPoints > 0) {
      await client.query(
        'UPDATE users_whatsapp SET points = points + $2, updated_at = now() WHERE id = $1',
        [winner.user_id, resultPoints]
      );
    }
  }

  let exactScorePredictions = 0;
  let exactScoreWinners = 0;
  let exactScoreWinnersWithoutVote = 0;

  if (Number.isInteger(finalHomeScore) && Number.isInteger(finalAwayScore)) {
    const { rows: predictions } = await client.query(
      `SELECT id, user_id, home_score, away_score
       FROM score_predictions
       WHERE poll_id = $1`,
      [pollId]
    );

    exactScorePredictions = predictions.length;
    const exactWinners = predictions.filter((prediction) =>
      Number(prediction.home_score) === Number(finalHomeScore)
      && Number(prediction.away_score) === Number(finalAwayScore)
    );

    exactScoreWinners = exactWinners.length;

    const votersByUserId = new Set(votes.map((vote) => Number(vote.user_id)));

    for (const winner of exactWinners) {
      const winnerUserId = Number(winner.user_id);

      if (!votersByUserId.has(winnerUserId)) {
        const insertFallbackResultScore = await client.query(
          `INSERT INTO scores (user_id, match_id, poll_id, points, reason, score_type)
           VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (user_id, match_id, poll_id, score_type) DO NOTHING
           RETURNING points`,
          [winner.user_id, matchId, pollId, resultPoints, `Acertou resultado pelo placar exato: ${finalResult}`, resultScoreType]
        );

        if (insertFallbackResultScore.rowCount > 0 && resultPoints > 0) {
          exactScoreWinnersWithoutVote += 1;
          await client.query(
            'UPDATE users_whatsapp SET points = points + $2, updated_at = now() WHERE id = $1',
            [winner.user_id, resultPoints]
          );
        }
      }

      const insertScore = await client.query(
        `INSERT INTO scores (user_id, match_id, poll_id, points, reason, score_type)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (user_id, match_id, poll_id, score_type) DO NOTHING
         RETURNING points`,
        [winner.user_id, matchId, pollId, exactScorePoints, `Acertou placar exato: ${finalHomeScore} x ${finalAwayScore}`, exactScoreType]
      );

      if (insertScore.rowCount > 0 && exactScorePoints > 0) {
        await client.query(
          'UPDATE users_whatsapp SET points = points + $2, updated_at = now() WHERE id = $1',
          [winner.user_id, exactScorePoints]
        );
      }
    }
  }


  let qualificationPredictions = 0;
  let qualificationWinners = 0;

  if (qualificationWinner === 'HOME' || qualificationWinner === 'AWAY') {
    const { rows: explicitPredictions } = await client.query(
      `SELECT id, user_id, qualified_result
       FROM qualification_predictions
       WHERE poll_id = $1`,
      [pollId]
    );

    const qualificationByUserId = new Map();

    for (const vote of votes) {
      const userId = Number(vote.user_id);
      if (vote.selected_result === 'HOME' || vote.selected_result === 'AWAY') {
        qualificationByUserId.set(userId, {
          user_id: vote.user_id,
          qualified_result: vote.selected_result,
          source: 'VOTE_IMPLIED'
        });
      }
    }

    for (const prediction of explicitPredictions) {
      const userId = Number(prediction.user_id);
      if (!qualificationByUserId.has(userId)) {
        qualificationByUserId.set(userId, {
          user_id: prediction.user_id,
          qualified_result: prediction.qualified_result,
          source: 'EXPLICIT'
        });
      }
    }

    const qualificationCandidates = Array.from(qualificationByUserId.values());
    qualificationPredictions = qualificationCandidates.length;

    const qualifierWinners = qualificationCandidates.filter((prediction) => prediction.qualified_result === qualificationWinner);
    qualificationWinners = qualifierWinners.length;

    for (const winner of qualifierWinners) {
      const insertScore = await client.query(
        `INSERT INTO scores (user_id, match_id, poll_id, points, reason, score_type)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (user_id, match_id, poll_id, score_type) DO NOTHING
         RETURNING points`,
        [winner.user_id, matchId, pollId, qualificationPoints, `Acertou classificado: ${qualificationWinner}`, qualificationScoreType]
      );

      if (insertScore.rowCount > 0 && qualificationPoints > 0) {
        await client.query(
          'UPDATE users_whatsapp SET points = points + $2, updated_at = now() WHERE id = $1',
          [winner.user_id, qualificationPoints]
        );
      }
    }
  }

  await client.query(
    `UPDATE polls SET status = 'SCORED', scored_at = now() WHERE id = $1`,
    [pollId]
  );

  return {
    votes: votes.length,
    winners: winners.length,
    exactScorePredictions,
    exactScoreWinners,
    exactScoreWinnersWithoutVote,
    qualificationPredictions,
    qualificationWinners
  };
}



async function findPollForRescore(id) {
  const numericId = Number(id);
  if (!Number.isInteger(numericId) || numericId <= 0) return null;

  const { rows } = await query(
    `SELECT
       p.id AS poll_id,
       p.match_id,
       p.status AS poll_status,
       p.scored_at,
       m.id AS db_match_id,
       m.external_match_id,
       m.home_team,
       m.away_team,
       m.utc_date,
       m.status AS match_status
     FROM polls p
     JOIN matches m ON m.id = p.match_id
     WHERE p.id = $1
        OR m.id = $1
        OR m.external_match_id = $1::text
     ORDER BY
       CASE WHEN p.id = $1 THEN 0 ELSE 1 END,
       p.created_at DESC
     LIMIT 1`,
    [numericId]
  );

  return rows[0] || null;
}

async function undoPollScoresInTransaction(client, pollId) {
  const { rows: totals } = await client.query(
    `SELECT user_id, COALESCE(SUM(points), 0)::int AS points
     FROM scores
     WHERE poll_id = $1
     GROUP BY user_id`,
    [pollId]
  );

  for (const row of totals) {
    const points = Number(row.points || 0);
    if (points !== 0) {
      await client.query(
        `UPDATE users_whatsapp
         SET points = points - $2,
             updated_at = now()
         WHERE id = $1`,
        [row.user_id, points]
      );
    }
  }

  const { rows: deletedScores } = await client.query(
    `DELETE FROM scores
     WHERE poll_id = $1
     RETURNING id, user_id, points, score_type`,
    [pollId]
  );

  await client.query(
    `UPDATE polls p
     SET status = 'OPEN',
         scored_at = NULL,
         result_check_after = m.utc_date + CASE
           WHEN COALESCE(NULLIF(UPPER(m.raw->>'stage'), ''), 'GROUP_STAGE') <> 'GROUP_STAGE'
             THEN interval '180 minutes'
           ELSE interval '120 minutes'
         END,
         last_result_check_at = NULL,
         result_check_count = 0
     FROM matches m
     WHERE p.id = $1
       AND m.id = p.match_id`,
    [pollId]
  );

  return {
    deletedScores: deletedScores.length,
    affectedUsers: totals.length,
    removedPoints: totals.reduce((sum, row) => sum + Number(row.points || 0), 0)
  };
}

export async function resetAndRescorePollByCommand({ text = '', chatId = env.waha.chatId } = {}) {
  const idText = String(text || '').replace(/^(!reapurar|\/reapurar|!reapurarjogo|\/reapurarjogo)\s*/i, '').trim();
  const id = Number(idText);

  if (!Number.isInteger(id) || id <= 0) {
    return {
      ok: false,
      message: '⚠️ Use assim: !reapurar 61\n\nPode ser o ID da enquete ou o ID interno do jogo no banco.'
    };
  }

  const poll = await findPollForRescore(id);
  if (!poll) {
    return {
      ok: false,
      message: `⚠️ Não encontrei enquete/jogo com ID ${id}.`
    };
  }

  let refresh;
  try {
    refresh = await refreshSingleMatchForRescore(poll);
  } catch (error) {
    return {
      ok: false,
      message: [
        '⚠️ Não consegui consultar a API antes da reapuração.',
        '',
        `Jogo: ${poll.home_team} x ${poll.away_team}`,
        `Erro: ${error?.response?.data?.message || error?.message || 'erro desconhecido'}`,
        '',
        'Nenhum ponto foi alterado. Tente novamente em alguns minutos.'
      ].join('\n')
    };
  }

  if (!refresh?.refreshed) {
    return {
      ok: false,
      message: [
        '⚠️ A API foi consultada, mas não retornou esse jogo agora.',
        '',
        `Jogo: ${poll.home_team} x ${poll.away_team}`,
        `Data consultada: ${refresh?.localDate || 'não identificada'}`,
        `Motivo: ${refresh?.reason || 'não informado'}`,
        '',
        'Nenhum ponto foi alterado. Confira o ID ou tente novamente mais tarde.'
      ].join('\n')
    };
  }

  const undo = await transaction(async (client) => undoPollScoresInTransaction(client, poll.poll_id));
  const scoreResult = await scoreDueRealPolls({ onlyPollId: poll.poll_id, force: true });
  const scoredNow = Array.isArray(scoreResult.scored) && scoreResult.scored.length > 0;

  const lines = [
    '♻️ Reapuração executada',
    '',
    `⚽ Jogo: ${poll.home_team} x ${poll.away_team}`,
    `🆔 Poll ID: ${poll.poll_id}`,
    `🆔 Match ID: ${poll.db_match_id}`,
    '',
    `🧹 Lançamentos removidos: ${undo.deletedScores}`,
    `👥 Usuários afetados: ${undo.affectedUsers}`,
    `➖ Pontos subtraídos: ${undo.removedPoints}`,
    `🔄 API consultada: ${refresh.localDate} — status ${refresh.status || 'não informado'}`,
    '',
    scoredNow
      ? '✅ O jogo foi reapurado novamente com os dados atuais.'
      : '⏳ Os pontos foram removidos e a enquete foi reaberta, mas o jogo ainda não está pronto para reapuração segura.'
  ];

  if (!scoredNow) {
    lines.push('O bot tentará apurar novamente nos próximos ciclos quando o jogo estiver FINISHED e, no mata-mata, com classificado identificado.');
  }

  return {
    ok: true,
    pollId: poll.poll_id,
    matchId: poll.db_match_id,
    undo,
    scoreResult,
    message: lines.join('\n')
  };
}

export async function scoreFinishedPolls() {
  return scoreDueRealPolls();
}

export async function sendWaterReminderToChat(chatId = env.waha.chatId) {
  const target = String(env.waterReminder?.targetText || '').trim();
  if (!target) {
    return { sent: false, skipped: true, reason: 'WATER_REMINDER_TARGET_TEXT não configurado' };
  }
  const text = `${target}, hora de ir beber água 💧`;
  await sendText({ chatId, text });
  return { sent: true, chatId, text };
}


export async function scoreDueTestPolls() {
  const { rows: duePolls } = await query(
    `SELECT
       p.id AS poll_id,
       p.match_id,
       m.home_team,
       m.away_team,
       m.raw,
       (m.raw->>'finishAt')::timestamptz AS finish_at,
       COALESCE(m.raw->>'finalResult', 'HOME') AS final_result
     FROM polls p
     JOIN matches m ON m.id = p.match_id
     WHERE p.status = 'OPEN'
       AND m.competition_code = 'TEST'
       AND m.raw ? 'finishAt'
       AND m.raw->>'finishAt' IS NOT NULL
       AND (m.raw->>'finishAt')::timestamptz <= now()`
  );

  const scored = [];

  for (const item of duePolls) {
    const finalResult = ['HOME', 'DRAW', 'AWAY'].includes(item.final_result) ? item.final_result : 'HOME';
    const { homeScore, awayScore } = getScoreFromResult(finalResult);

    const result = await transaction(async (client) => {
      await client.query(
        `UPDATE matches
         SET status = 'FINISHED', home_score = $1, away_score = $2, result = $3, updated_at = now()
         WHERE id = $4`,
        [homeScore, awayScore, finalResult, item.match_id]
      );

      const scoreResult = await scorePollInTransaction(client, {
        pollId: item.poll_id,
        matchId: item.match_id,
        finalResult,
        finalHomeScore: homeScore,
        finalAwayScore: awayScore,
        reasonPrefix: 'Acertou teste',
        resultPoints: 0,
        exactScorePoints: 0,
        resultScoreType: 'TEST_RESULT',
        exactScoreType: 'TEST_EXACT_SCORE'
      });

      return {
        pollId: item.poll_id,
        match: `${item.home_team} x ${item.away_team}`,
        score: `${homeScore} x ${awayScore}`,
        result: finalResult,
        votes: scoreResult.votes,
        winners: scoreResult.winners,
        exactScorePredictions: scoreResult.exactScorePredictions,
        exactScoreWinners: scoreResult.exactScoreWinners,
        exactScoreWinnersWithoutVote: scoreResult.exactScoreWinnersWithoutVote,
        reportDate: localISODateFromUTC(item.finish_at || new Date().toISOString(), env.timezone)
      };
    });

    scored.push(result);
  }

  if (scored.length > 0) {
    const lines = scored.map((item) => `• ${item.match}: ${item.score} — ${item.winners}/${item.votes} acertaram`);
    await sendText({ text: `🧪 Resultado do teste:\n\n${lines.join('\n')}` });
    await sendRankingToChat();
  }

  return { scored };
}



const CRYSTAL_BALL_LOCK_AT = new Date('2026-06-26T00:00:00-03:00');
const CRYSTAL_BALL_LOCK_LABEL = 'quarta-feira, 25/06, às 23:59';

function isCrystalBallLocked() {
  return Date.now() >= CRYSTAL_BALL_LOCK_AT.getTime();
}

function getCrystalBallLockReason() {
  return `As escolhas da bola de cristal podiam ser feitas ou alteradas somente até ${CRYSTAL_BALL_LOCK_LABEL}. Agora o oráculo fechou a lojinha.`;
}

function normalizeCrystalTeamName(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function parseCrystalBallCommand(text) {
  const match = String(text || '').match(/^\s*(?:!campeão|\/campeão|!campeao|\/campeao)\s+(.+)$/i);
  if (!match) return null;

  const team = match[1].trim().replace(/\s+/g, ' ').slice(0, 80);
  if (!team) return null;

  return { team, normalizedTeam: normalizeCrystalTeamName(team) };
}

function parseCrystalExtraCommand(text, commands) {
  const escaped = commands.map((cmd) => cmd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const match = String(text || '').match(new RegExp(`^\\s*(?:${escaped})\\s+(.+)$`, 'i'));
  if (!match) return null;
  const value = match[1].trim().replace(/\s+/g, ' ').slice(0, 100);
  if (!value) return null;
  return { value, normalizedValue: normalizeCrystalTeamName(value) };
}

async function ensureCrystalUser(client, whatsappId, name) {
  const userResult = await client.query(
    `INSERT INTO users_whatsapp (whatsapp_id, name, updated_at)
     VALUES ($1, $2, now())
     ON CONFLICT (whatsapp_id) DO UPDATE SET
       name = CASE
         WHEN users_whatsapp.name IS NULL OR users_whatsapp.name = '' THEN COALESCE(EXCLUDED.name, users_whatsapp.name)
         ELSE users_whatsapp.name
       END,
       updated_at = now()
     RETURNING id, COALESCE(name, whatsapp_id) AS name`,
    [whatsappId, name]
  );
  return userResult.rows[0];
}

export function getCrystalBallHelpMessage() {
  return [
    '🔮 Bola de cristal da Copa',
    '',
    'Aqui você registra seus palpites especiais para o fim da Copa. É o palpite místico, sem VAR e sem arrependimento público.',
    '',
    'Pontuação:',
    '🏆 Campeão certo: +3 pontos',
    '🥈 Vice-campeão certo: +2 pontos',
    '🎯 Artilheiro certo: +2 pontos',
    '',
    `⏰ Prazo: as escolhas podem ser feitas ou alteradas somente até ${CRYSTAL_BALL_LOCK_LABEL}. Depois disso, não dá para trocar nem chorando no VAR.`,
    '',
    'Como participar:',
    '• !campeão Brasil',
    '• !vice França',
    '• !artilheiro Mbappé',
    '',
    'Para ver as escolhas da galera:',
    '• !campeões',
    '',
    'A apuração é feita pelo admin no fim da Copa.'
  ].join('\n');
}

export async function registerCrystalBallPrediction({ whatsappId, name, text }) {
  if (!whatsappId) {
    return { saved: false, reason: 'Não consegui identificar quem enviou a mensagem.' };
  }

  const parsed = parseCrystalBallCommand(text);
  if (!parsed) {
    return {
      saved: false,
      reason: 'Formato inválido. Use assim: !campeão Brasil'
    };
  }

  if (isCrystalBallLocked()) {
    return { saved: false, reason: getCrystalBallLockReason() };
  }

  if (isCrystalBallLocked()) {
    return { saved: false, reason: getCrystalBallLockReason() };
  }

  if (isCrystalBallLocked()) {
    return { saved: false, reason: getCrystalBallLockReason() };
  }

  const predictionTimestampSeconds = Math.floor(Date.now() / 1000);

  return transaction(async (client) => {
    const user = await ensureCrystalUser(client, whatsappId, name);

    const existingResult = await client.query(
      `SELECT team, awarded_at, awarded_points
       FROM crystal_ball_predictions
       WHERE user_id = $1`,
      [user.id]
    );

    const existing = existingResult.rows[0];
    if (existing?.awarded_at) {
      return {
        saved: false,
        reason: `Sua bola de cristal de campeão já foi apurada como ${existing.team}. Depois da apuração não é possível alterar.`
      };
    }

    const predictionResult = await client.query(
      `INSERT INTO crystal_ball_predictions (
         user_id, team, normalized_team, prediction_timestamp, updated_at
       ) VALUES ($1,$2,$3,$4,now())
       ON CONFLICT (user_id) DO UPDATE SET
         team = EXCLUDED.team,
         normalized_team = EXCLUDED.normalized_team,
         prediction_timestamp = EXCLUDED.prediction_timestamp,
         updated_at = now()
       WHERE crystal_ball_predictions.awarded_at IS NULL
       RETURNING *`,
      [user.id, parsed.team, parsed.normalizedTeam, predictionTimestampSeconds]
    );

    return {
      saved: true,
      userName: user.name,
      kind: 'campeão',
      team: predictionResult.rows[0].team,
      previousTeam: existing?.team || null
    };
  });
}

export async function registerCrystalBallVicePrediction({ whatsappId, name, text }) {
  if (!whatsappId) return { saved: false, reason: 'Não consegui identificar quem enviou a mensagem.' };
  const parsed = parseCrystalExtraCommand(text, ['!vice', '/vice']);
  if (!parsed) return { saved: false, reason: 'Formato inválido. Use assim: !vice França' };

  const predictionTimestampSeconds = Math.floor(Date.now() / 1000);

  return transaction(async (client) => {
    const user = await ensureCrystalUser(client, whatsappId, name);
    const { rows: existingRows } = await client.query('SELECT vice_team, vice_awarded_at FROM crystal_ball_predictions WHERE user_id = $1', [user.id]);
    const existing = existingRows[0];
    if (existing?.vice_awarded_at) {
      return { saved: false, reason: `Seu palpite de vice já foi apurado como ${existing.vice_team}.` };
    }

    const { rows } = await client.query(
      `INSERT INTO crystal_ball_predictions (user_id, team, normalized_team, vice_team, normalized_vice_team, prediction_timestamp, updated_at)
       VALUES ($1, '', '', $2, $3, $4, now())
       ON CONFLICT (user_id) DO UPDATE SET
         vice_team = EXCLUDED.vice_team,
         normalized_vice_team = EXCLUDED.normalized_vice_team,
         prediction_timestamp = EXCLUDED.prediction_timestamp,
         updated_at = now()
       WHERE crystal_ball_predictions.vice_awarded_at IS NULL
       RETURNING *`,
      [user.id, parsed.value, parsed.normalizedValue, predictionTimestampSeconds]
    );

    return { saved: true, userName: user.name, kind: 'vice', team: rows[0].vice_team, previousTeam: existing?.vice_team || null };
  });
}

export async function registerCrystalBallTopScorerPrediction({ whatsappId, name, text }) {
  if (!whatsappId) return { saved: false, reason: 'Não consegui identificar quem enviou a mensagem.' };
  const parsed = parseCrystalExtraCommand(text, ['!artilheiro', '/artilheiro']);
  if (!parsed) return { saved: false, reason: 'Formato inválido. Use assim: !artilheiro Mbappé' };

  const predictionTimestampSeconds = Math.floor(Date.now() / 1000);

  return transaction(async (client) => {
    const user = await ensureCrystalUser(client, whatsappId, name);
    const { rows: existingRows } = await client.query('SELECT top_scorer, top_scorer_awarded_at FROM crystal_ball_predictions WHERE user_id = $1', [user.id]);
    const existing = existingRows[0];
    if (existing?.top_scorer_awarded_at) {
      return { saved: false, reason: `Seu palpite de artilheiro já foi apurado como ${existing.top_scorer}.` };
    }

    const { rows } = await client.query(
      `INSERT INTO crystal_ball_predictions (user_id, team, normalized_team, top_scorer, normalized_top_scorer, prediction_timestamp, updated_at)
       VALUES ($1, '', '', $2, $3, $4, now())
       ON CONFLICT (user_id) DO UPDATE SET
         top_scorer = EXCLUDED.top_scorer,
         normalized_top_scorer = EXCLUDED.normalized_top_scorer,
         prediction_timestamp = EXCLUDED.prediction_timestamp,
         updated_at = now()
       WHERE crystal_ball_predictions.top_scorer_awarded_at IS NULL
       RETURNING *`,
      [user.id, parsed.value, parsed.normalizedValue, predictionTimestampSeconds]
    );

    return { saved: true, userName: user.name, kind: 'artilheiro', team: rows[0].top_scorer, previousTeam: existing?.top_scorer || null };
  });
}

export async function getCrystalBallPredictions() {
  const { rows } = await query(
    `SELECT
       cbp.team,
       cbp.normalized_team,
       cbp.awarded_at,
       cbp.awarded_points,
       cbp.vice_team,
       cbp.normalized_vice_team,
       cbp.vice_awarded_at,
       cbp.vice_awarded_points,
       cbp.top_scorer,
       cbp.normalized_top_scorer,
       cbp.top_scorer_awarded_at,
       cbp.top_scorer_awarded_points,
       COALESCE(u.name, u.whatsapp_id) AS user_name,
       u.whatsapp_id,
       cbp.updated_at
     FROM crystal_ball_predictions cbp
     JOIN users_whatsapp u ON u.id = cbp.user_id
     ORDER BY cbp.updated_at ASC`
  );

  return rows;
}

function pushGroupedPredictions(lines, title, predictions, keyField, valueField) {
  const valid = predictions.filter((item) => item[valueField]);
  if (!valid.length) {
    lines.push('', title, 'Ninguém ainda. O oráculo está desempregado.');
    return;
  }

  const grouped = new Map();
  for (const prediction of valid) {
    const key = prediction[keyField] || normalizeCrystalTeamName(prediction[valueField]);
    if (!grouped.has(key)) grouped.set(key, { value: prediction[valueField], users: [] });
    grouped.get(key).users.push(prediction.user_name);
  }

  lines.push('', title);
  for (const item of grouped.values()) {
    lines.push(`• ${item.value}: ${item.users.join(', ')}`);
  }
}

export function formatCrystalBallPredictionsMessage(predictions) {
  const lines = [
    '🔮 Bola de cristal da Copa',
    '',
    'Palpites especiais do grupo:'
  ];

  if (!predictions || predictions.length === 0) {
    lines.push('', 'Ainda ninguém fez escolhas.');
    lines.push('', 'Use !cristal para ver como funciona.');
    return lines.join('\n');
  }

  pushGroupedPredictions(lines, '🏆 Campeão (+3 pts)', predictions, 'normalized_team', 'team');
  pushGroupedPredictions(lines, '🥈 Vice-campeão (+2 pts)', predictions, 'normalized_vice_team', 'vice_team');
  pushGroupedPredictions(lines, '🎯 Artilheiro (+2 pts)', predictions, 'normalized_top_scorer', 'top_scorer');

  lines.push('', `⏰ Prazo de alterações: ${CRYSTAL_BALL_LOCK_LABEL}.`, 'Use !cristal para ver as regras da bola de cristal.');
  return lines.join('\n');
}

export async function sendCrystalBallPredictionsToChat(chatId = env.waha.chatId) {
  const predictions = await getCrystalBallPredictions();
  const text = formatCrystalBallPredictionsMessage(predictions);
  await sendText({ chatId, text });
  return { sent: true, predictions };
}

async function awardCrystalField({ value, normalizedValue, field, normalizedField, awardedAtField, awardedPointsField, scoreType, points, emptyReason }) {
  const cleanValue = String(value || '').trim().replace(/\s+/g, ' ').slice(0, 100);
  const normalized = normalizedValue || normalizeCrystalTeamName(cleanValue);
  if (!cleanValue || !normalized) return { awarded: false, reason: emptyReason };

  return transaction(async (client) => {
    const winnersResult = await client.query(
      `SELECT cbp.id, cbp.user_id, cbp.${field} AS prediction, COALESCE(u.name, u.whatsapp_id) AS user_name
       FROM crystal_ball_predictions cbp
       JOIN users_whatsapp u ON u.id = cbp.user_id
       WHERE cbp.${normalizedField} = $1
         AND cbp.${awardedAtField} IS NULL
       ORDER BY cbp.updated_at ASC`,
      [normalized]
    );

    const winners = winnersResult.rows;
    for (const winner of winners) {
      await client.query('UPDATE users_whatsapp SET points = points + $2, updated_at = now() WHERE id = $1', [winner.user_id, points]);
      await client.query(
        `INSERT INTO scores (user_id, match_id, poll_id, points, reason, score_type)
         SELECT $1, m.id, p.id, $2, $3, $4
         FROM matches m
         JOIN polls p ON p.match_id = m.id
         ORDER BY m.utc_date DESC
         LIMIT 1
         ON CONFLICT DO NOTHING`,
        [winner.user_id, points, `Bola de cristal: ${cleanValue}`, scoreType]
      ).catch(() => null);
      await client.query(`UPDATE crystal_ball_predictions SET ${awardedAtField} = now(), ${awardedPointsField} = $2, updated_at = now() WHERE id = $1`, [winner.id, points]);
    }

    await client.query(
      `UPDATE crystal_ball_predictions
       SET ${awardedAtField} = now(), ${awardedPointsField} = 0, updated_at = now()
       WHERE ${awardedAtField} IS NULL
         AND COALESCE(${normalizedField}, '') <> $1`,
      [normalized]
    );

    return { awarded: true, value: cleanValue, points, winners: winners.map((winner) => winner.user_name), winnerCount: winners.length };
  });
}

export async function awardCrystalBallChampion({ championTeam }) {
  const result = await awardCrystalField({
    value: championTeam,
    field: 'team',
    normalizedField: 'normalized_team',
    awardedAtField: 'awarded_at',
    awardedPointsField: 'awarded_points',
    scoreType: 'CRYSTAL_CHAMPION',
    points: 3,
    emptyReason: 'Campeão não informado. Use: !apuracampeão Brasil'
  });
  return { ...result, championTeam: result.value };
}

export async function awardCrystalBallVice({ viceTeam }) {
  const result = await awardCrystalField({
    value: viceTeam,
    field: 'vice_team',
    normalizedField: 'normalized_vice_team',
    awardedAtField: 'vice_awarded_at',
    awardedPointsField: 'vice_awarded_points',
    scoreType: 'CRYSTAL_VICE',
    points: 2,
    emptyReason: 'Vice não informado. Use: !apuravice França'
  });
  return { ...result, viceTeam: result.value };
}

export async function awardCrystalBallTopScorer({ topScorer }) {
  const result = await awardCrystalField({
    value: topScorer,
    field: 'top_scorer',
    normalizedField: 'normalized_top_scorer',
    awardedAtField: 'top_scorer_awarded_at',
    awardedPointsField: 'top_scorer_awarded_points',
    scoreType: 'CRYSTAL_TOP_SCORER',
    points: 2,
    emptyReason: 'Artilheiro não informado. Use: !apuraartilheiro Mbappé'
  });
  return { ...result, topScorer: result.value };
}


function resultLabel(finalResult, homeTeam, awayTeam) {
  if (finalResult === 'HOME') return `${homeTeam} venceu`;
  if (finalResult === 'AWAY') return `${awayTeam} venceu`;
  if (finalResult === 'DRAW') return 'Empate';
  return 'Resultado indefinido';
}

async function formatScoredPollMessage(item) {
  const { rows: resultWinners } = await query(
    `SELECT COALESCE(u.name, u.whatsapp_id) AS user_name
     FROM scores s
     JOIN users_whatsapp u ON u.id = s.user_id
     WHERE s.poll_id = $1
       AND s.score_type = 'RESULT'
       AND s.points > 0
     ORDER BY u.name NULLS LAST, u.whatsapp_id`,
    [item.pollId]
  );

  const { rows: exactWinners } = await query(
    `SELECT COALESCE(u.name, u.whatsapp_id) AS user_name
     FROM scores s
     JOIN users_whatsapp u ON u.id = s.user_id
     WHERE s.poll_id = $1
       AND s.score_type = 'EXACT_SCORE'
       AND s.points > 0
     ORDER BY u.name NULLS LAST, u.whatsapp_id`,
    [item.pollId]
  );

  const { rows: qualifierWinners } = item.isKnockout ? await query(
    `SELECT COALESCE(u.name, u.whatsapp_id) AS user_name
     FROM scores s
     JOIN users_whatsapp u ON u.id = s.user_id
     WHERE s.poll_id = $1
       AND s.score_type = 'QUALIFIER'
       AND s.points > 0
     ORDER BY u.name NULLS LAST, u.whatsapp_id`,
    [item.pollId]
  ) : { rows: [] };

  const { rows: pointsRows } = await query(
    `SELECT
       COALESCE(u.name, u.whatsapp_id) AS user_name,
       SUM(s.points)::int AS points,
       BOOL_OR(s.score_type = 'RESULT') AS hit_result,
       BOOL_OR(s.score_type = 'EXACT_SCORE') AS hit_exact_score,
       BOOL_OR(s.score_type = 'QUALIFIER') AS hit_qualifier
     FROM scores s
     JOIN users_whatsapp u ON u.id = s.user_id
     WHERE s.poll_id = $1
       AND s.points > 0
       AND s.score_type IN ('RESULT', 'EXACT_SCORE', 'QUALIFIER')
     GROUP BY u.id, u.name, u.whatsapp_id
     ORDER BY points DESC, u.name NULLS LAST, u.whatsapp_id`,
    [item.pollId]
  );

  const [homeTeam, awayTeam] = String(item.match || '').split(' x ');
  const formatNames = (rows) => rows.length ? rows.map((row) => `- ${row.user_name}`).join('\n') : '- Ninguém';
  const formatPoints = (rows) => {
    if (!rows.length) return '- Ninguém pontuou';

    return rows.map((row) => {
      const reasons = [];
      if (row.hit_result) reasons.push('resultado');
      if (row.hit_exact_score) reasons.push('placar exato');
      if (row.hit_qualifier) reasons.push('classificado');

      const points = Number(row.points || 0);
      const plural = points === 1 ? 'ponto' : 'pontos';
      const reasonText = reasons.length ? ` (${reasons.join(' + ')})` : '';
      return `- ${row.user_name}: +${points} ${plural}${reasonText}`;
    }).join('\n');
  };

  const lines = [
    '🏁 Resultado final',
    '',
    `⚽ ${item.match}`,
    item.isKnockout ? `📊 Placar no tempo regular: ${item.score}${item.penaltyScore ? ` (pênaltis: ${item.penaltyScore})` : ''}` : `📊 Placar: ${item.score}`,
    item.isKnockout
      ? `✅ Resultado no tempo regular: ${resultLabel(item.result, homeTeam || 'Mandante', awayTeam || 'Visitante')}`
      : `✅ Resultado: ${resultLabel(item.result, homeTeam || 'Mandante', awayTeam || 'Visitante')}`
  ];

  if (item.isKnockout) {
    lines.push(`🏆 Classificado: ${item.qualifiedTeam || 'não identificado'}${item.durationLabel ? ` (${item.durationLabel})` : ''}`);
  }

  lines.push(
    '',
    '✅ Acertaram o resultado:',
    formatNames(resultWinners),
    '',
    '🎯 Acertaram o placar exato:',
    formatNames(exactWinners)
  );

  if (item.isKnockout) {
    lines.push(
      '',
      '🏆 Acertaram o classificado:',
      formatNames(qualifierWinners)
    );
  }

  lines.push(
    '',
    '🏆 Pontos distribuídos:',
    formatPoints(pointsRows)
  );

  return lines.join('\n');
}

function getLocalDateParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: env.timezone,
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(date);

  const get = (type) => parts.find((part) => part.type === type)?.value;
  const weekdayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hour: Number(get('hour')),
    weekday: weekdayMap[get('weekday')] ?? 0
  };
}

function addDaysToDateOnly({ year, month, day }, days) {
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate()
  };
}

function formatDateOnly({ year, month, day }) {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}


function isSundayNightOrMondayMorningForWeeklySummary(date = new Date()) {
  const local = getLocalDateParts(date);
  return (local.weekday === 0 && local.hour >= 18) || (local.weekday === 1 && local.hour < 12);
}

function getDailyReportWindow(reportDate) {
  const [year, month, day] = String(reportDate).split('-').map(Number);
  const nextDay = formatDateOnly(addDaysToDateOnly({ year, month, day }, 1));

  return {
    startLocal: `${reportDate} 04:00:00`,
    endLocal: `${nextDay} 04:00:00`
  };
}

async function hasPendingPollsForLocalDate(reportDate) {
  const { startLocal, endLocal } = getDailyReportWindow(reportDate);

  const { rows } = await query(
    `SELECT m.id
     FROM matches m
     LEFT JOIN polls p ON p.match_id = m.id
     WHERE (m.utc_date AT TIME ZONE $1) >= $2::timestamp
       AND (m.utc_date AT TIME ZONE $1) < $3::timestamp
       AND COALESCE(m.competition_code, '') <> 'TEST'
       AND (
         p.status = 'OPEN'
         OR UPPER(COALESCE(m.status, '')) NOT IN ('FINISHED', 'AWARDED', 'CANCELLED')
       )
     LIMIT 1`,
    [env.timezone, startLocal, endLocal]
  );

  return rows.length > 0;
}

async function getDailySummary(reportDate = todayISODate(env.timezone)) {
  const { startLocal, endLocal } = getDailyReportWindow(reportDate);
  const params = [env.timezone, startLocal, endLocal];

  const { rows: matches } = await query(
    `SELECT id, home_team, away_team, home_score, away_score, result, status, utc_date
     FROM matches
     WHERE (utc_date AT TIME ZONE $1) >= $2::timestamp
       AND (utc_date AT TIME ZONE $1) < $3::timestamp
       AND COALESCE(competition_code, '') <> 'TEST'
     ORDER BY utc_date ASC`,
    params
  );

  const { rows: participants } = await query(
    `WITH active_users AS (
       SELECT DISTINCT v.user_id
       FROM votes v
       JOIN polls p ON p.id = v.poll_id
       JOIN matches m ON m.id = p.match_id
       WHERE (m.utc_date AT TIME ZONE $1) >= $2::timestamp
         AND (m.utc_date AT TIME ZONE $1) < $3::timestamp
         AND COALESCE(m.competition_code, '') <> 'TEST'
       UNION
       SELECT DISTINCT sp.user_id
       FROM score_predictions sp
       JOIN matches m ON m.id = sp.match_id
       WHERE (m.utc_date AT TIME ZONE $1) >= $2::timestamp
         AND (m.utc_date AT TIME ZONE $1) < $3::timestamp
         AND COALESCE(m.competition_code, '') <> 'TEST'
       UNION
       SELECT DISTINCT s.user_id
       FROM scores s
       JOIN matches m ON m.id = s.match_id
       WHERE (m.utc_date AT TIME ZONE $1) >= $2::timestamp
         AND (m.utc_date AT TIME ZONE $1) < $3::timestamp
         AND COALESCE(m.competition_code, '') <> 'TEST'
     ), score_stats AS (
       SELECT
         s.user_id,
         COALESCE(SUM(s.points), 0)::int AS day_points,
         COUNT(*) FILTER (WHERE s.score_type = 'RESULT')::int AS result_hits,
         COUNT(*) FILTER (WHERE s.score_type = 'EXACT_SCORE')::int AS exact_hits
       FROM scores s
       JOIN matches m ON m.id = s.match_id
       WHERE (m.utc_date AT TIME ZONE $1) >= $2::timestamp
         AND (m.utc_date AT TIME ZONE $1) < $3::timestamp
         AND COALESCE(m.competition_code, '') <> 'TEST'
       GROUP BY s.user_id
     )
     SELECT
       u.id,
       COALESCE(u.name, u.whatsapp_id) AS name,
       COALESCE(ss.day_points, 0) AS day_points,
       COALESCE(ss.result_hits, 0) AS result_hits,
       COALESCE(ss.exact_hits, 0) AS exact_hits
     FROM users_whatsapp u
     LEFT JOIN score_stats ss ON ss.user_id = u.id
     WHERE u.id IN (SELECT user_id FROM active_users)`,
    params
  );

  const byPointsDesc = [...participants].sort((a, b) => Number(b.day_points) - Number(a.day_points) || String(a.name).localeCompare(String(b.name), 'pt-BR'));
  const byPointsAsc = [...participants].sort((a, b) => Number(a.day_points) - Number(b.day_points) || String(a.name).localeCompare(String(b.name), 'pt-BR'));
  const byResultHits = participants.filter((item) => Number(item.result_hits) > 0)
    .sort((a, b) => Number(b.result_hits) - Number(a.result_hits) || String(a.name).localeCompare(String(b.name), 'pt-BR'));
  const byExactHits = participants.filter((item) => Number(item.exact_hits) > 0)
    .sort((a, b) => Number(b.exact_hits) - Number(a.exact_hits) || String(a.name).localeCompare(String(b.name), 'pt-BR'));

  return {
    reportDate,
    matches,
    participants,
    topPoints: byPointsDesc.slice(0, 5),
    lowPoints: byPointsAsc.slice(0, 5),
    topResultHits: byResultHits.slice(0, 5),
    topExactScores: byExactHits.slice(0, 5),
    totalParticipants: participants.length,
    totalPoints: participants.reduce((sum, item) => sum + Number(item.day_points || 0), 0),
    totalResultHits: participants.reduce((sum, item) => sum + Number(item.result_hits || 0), 0),
    totalExactScores: participants.reduce((sum, item) => sum + Number(item.exact_hits || 0), 0)
  };
}

function formatDailyMatchResult(match) {
  const hasScore = Number.isInteger(match.home_score) && Number.isInteger(match.away_score);
  const score = hasScore ? `${match.home_score} x ${match.away_score}` : formatMatchStatusLabel(match.status);
  return `• ${match.home_team} x ${match.away_team}: ${score}`;
}

function buildDailySummaryMessage(summary) {
  const lines = [
    '🌙 Resumo do dia',
    '',
    `📅 ${summary.reportDate}`,
    `👥 Participantes ativos: ${summary.totalParticipants}`,
    `🎲 Pontos distribuídos: ${summary.totalPoints}`,
    `✅ Acertos na enquete: ${summary.totalResultHits}`,
    `🎯 Placares exatos: ${summary.totalExactScores}`,
    ''
  ];

  lines.push('🏁 Jogos do dia');
  const finishedMatches = summary.matches.filter((match) => ['FINISHED', 'AWARDED'].includes(String(match.status || '').toUpperCase()));
  lines.push(finishedMatches.length ? finishedMatches.map(formatDailyMatchResult).join('\n') : '• Nenhum jogo finalizado ainda.');

  lines.push('', '🔥 Quem mais pontuou hoje');
  lines.push(formatPeopleList(summary.topPoints, 'day_points', 'ponto', 'pontos'));

  lines.push('', '🗳️ Quem mais acertou na enquete');
  lines.push(formatPeopleList(summary.topResultHits, 'result_hits', 'acerto', 'acertos'));

  lines.push('', '🎯 Snipers do placar exato');
  lines.push(formatPeopleList(summary.topExactScores, 'exact_hits', 'placar exato', 'placares exatos'));

  lines.push('', '💀 Menos pontuaram no dia');
  lines.push(formatPeopleList(summary.lowPoints, 'day_points', 'ponto', 'pontos'));

  const rankingPreview = summary.topPoints?.[0]
    ? `📢 Recado do VAR: ${summary.topPoints[0].name} dorme no topo do dia. Amanhã tem mais sofrimento.`
    : '📢 Recado do VAR: ninguém pontuou hoje. Dia tecnicamente triste para a bet.';
  lines.push('', rankingPreview);

  return lines.join('\n');
}

export async function sendDailySummaryToChat(chatId = env.waha.chatId, { reportDate = todayISODate(env.timezone), force = false } = {}) {
  if (!force && isSundayNightOrMondayMorningForWeeklySummary()) {
    return { sent: false, reason: 'Resumo diário suprimido porque o resumo semanal será enviado na janela de domingo/segunda.', reportDate };
  }

  const pending = await hasPendingPollsForLocalDate(reportDate);
  if (pending && !force) {
    return { sent: false, reason: 'Ainda há enquete/jogo pendente de apuração no dia.', reportDate };
  }

  const { rows: existing } = await query(
    `SELECT id, sent_at
     FROM daily_reports
     WHERE report_date = $1
       AND chat_id = $2
     LIMIT 1`,
    [reportDate, chatId]
  );

  if (existing.length && !force) {
    return { sent: false, reason: 'Resumo diário já enviado.', reportDate };
  }

  const summary = await getDailySummary(reportDate);
  if (!summary.totalParticipants && !force) {
    return { sent: false, reason: 'Nenhum participante ativo no dia.', reportDate };
  }

  // Trava anti-spam: no modo automático, marca como enviado ANTES de mandar no grupo.
  // Isso impede repetição a cada ciclo caso o envio/atualização do resumo falhe depois.
  if (!force) {
    try {
      await query(
        `INSERT INTO daily_reports (report_date, chat_id, sent_at)
         VALUES ($1, $2, now())
         ON CONFLICT (report_date, chat_id) DO NOTHING`,
        [reportDate, chatId]
      );
    } catch (error) {
      if (error?.code === '23505') {
        return { sent: false, reason: 'Resumo diário já enviado.', reportDate };
      }
      throw error;
    }
  }

  const text = buildDailySummaryMessage(summary);
  await sendText({ chatId, text });

  // Atualização opcional do JSON do resumo. Se a coluna summary não existir em banco antigo,
  // não derruba o bot nem causa reenvio infinito.
  try {
    if (force) {
      await query(
        `INSERT INTO daily_reports (report_date, chat_id, summary, sent_at)
         VALUES ($1, $2, $3::jsonb, now())
         ON CONFLICT (report_date, chat_id) DO UPDATE SET
           summary = EXCLUDED.summary,
           sent_at = now()`,
        [reportDate, chatId, JSON.stringify(summary)]
      );
    } else {
      await query(
        `UPDATE daily_reports
         SET summary = $3::jsonb, sent_at = now()
         WHERE report_date = $1
           AND chat_id = $2`,
        [reportDate, chatId, JSON.stringify(summary)]
      );
    }
  } catch (error) {
    console.error('[dailySummary] Não foi possível salvar o JSON do resumo diário, mas o envio não será repetido.', {
      reportDate,
      code: error?.code,
      message: error?.message
    });
  }

  return { sent: true, reportDate, summary };
}


export function getAutomaticDailySummaryReportDate(now = new Date()) {
  const local = getLocalDateParts(now);
  return formatDateOnly(addDaysToDateOnly(local, -1));
}

function isAutomaticDailySummaryWindow(now = new Date()) {
  const local = getLocalDateParts(now);
  // Resumo diário automático só roda depois da virada do dia.
  // Mantemos a janela até 08:59 para permitir apuração de jogos da madrugada (janela até 04:00).
  // Fora disso, apenas o comando manual !resumodia pode enviar resumo.
  return local.hour >= 0 && local.hour < 9;
}

export async function sendAutomaticDailySummaryToChat(chatId = env.waha.chatId, { now = new Date() } = {}) {
  const local = getLocalDateParts(now);

  if (!isAutomaticDailySummaryWindow(now)) {
    return { sent: false, reason: 'Fora da janela automática do resumo diário.', hour: local.hour };
  }

  const reportDate = getAutomaticDailySummaryReportDate(now);
  return sendDailySummaryToChat(chatId, { reportDate, force: false });
}

function getWeeklyReportWindow(now = new Date()) {
  const local = getLocalDateParts(now);
  const daysSinceMonday = (local.weekday + 6) % 7;
  const weekStartParts = addDaysToDateOnly(local, -daysSinceMonday);
  const weekEndParts = addDaysToDateOnly(weekStartParts, 7);

  return {
    local,
    weekStartDate: formatDateOnly(weekStartParts),
    weekEndDate: formatDateOnly(weekEndParts),
    startLocal: `${formatDateOnly(weekStartParts)} 00:00:00`,
    endLocal: `${formatDateOnly(weekEndParts)} 04:00:00`
  };
}

function isWeeklyReportTime(local) {
  // Domingo à noite ou segunda de manhã. Se houver jogo pendente, a função espera.
  return (local.weekday === 0 && local.hour >= 18) || (local.weekday === 1 && local.hour < 12);
}

function shouldSkipAutomaticRankingBecauseWeeklySummary(now = new Date()) {
  const local = getLocalDateParts(now);
  // Como domingo à noite é reservado para o resumo semanal, evitamos mandar ranking automático
  // depois das apurações desse período. Na madrugada/manha de segunda, o resumo semanal ainda
  // cobre jogos de domingo que começaram tarde ou viraram a madrugada.
  return isWeeklyReportTime(local);
}

function normalizeNameKeySql(expression) {
  return `regexp_replace(lower(coalesce(${expression}, '')), '[^a-z0-9]', '', 'g')`;
}

function formatPeopleList(rows, valueKey, valueLabelSingular, valueLabelPlural) {
  if (!rows || rows.length === 0) return 'Ninguém apareceu por aqui.';
  return rows.map((row, index) => {
    const value = Number(row[valueKey] || 0);
    const label = value === 1 ? valueLabelSingular : valueLabelPlural;
    return `${index + 1}. ${row.name} — ${value} ${label}`;
  }).join('\n');
}

function buildWeeklySummaryMessage(summary) {
  const topPoints = summary.topPoints || [];
  const topResultHits = summary.topResultHits || [];
  const topExactScores = summary.topExactScores || [];
  const lowPoints = summary.lowPoints || [];
  const totalParticipants = Number(summary.totalParticipants || 0);
  const totalPoints = Number(summary.totalPoints || 0);
  const totalResultHits = Number(summary.totalResultHits || 0);
  const totalExactScores = Number(summary.totalExactScores || 0);

  const champion = topPoints[0];
  const lantern = lowPoints[0];

  const lines = [
    '📆 Resumo da semana',
    '',
    `🗓️ Período: ${summary.weekStartDate} até ${summary.weekEndDate} 04:00`,
    `👥 Participantes ativos: ${totalParticipants}`,
    `🎲 Pontos distribuídos: ${totalPoints}`,
    `✅ Acertos na enquete: ${totalResultHits}`,
    `🎯 Placares exatos: ${totalExactScores}`,
    ''
  ];

  if (champion) {
    lines.push(`👑 Dono da semana: ${champion.name}, com ${champion.week_points} ponto(s).`);
  }

  if (lantern) {
    lines.push(`💀 Lanterna da semana: ${lantern.name}, com ${lantern.week_points} ponto(s). A Coca sem rótulo tremeu aqui.`);
  }

  lines.push('', '🔥 Quem mais pontuou');
  lines.push(formatPeopleList(topPoints, 'week_points', 'ponto', 'pontos'));

  lines.push('', '🗳️ Quem mais acertou na enquete');
  lines.push(formatPeopleList(topResultHits, 'result_hits', 'acerto', 'acertos'));

  lines.push('', '🎯 Snipers do placar exato');
  lines.push(formatPeopleList(topExactScores, 'exact_hits', 'placar exato', 'placares exatos'));

  lines.push('', '💀 Menos pontuaram na semana');
  lines.push(formatPeopleList(lowPoints, 'week_points', 'ponto', 'pontos'));

  if (summary.manualAdjustments?.length) {
    lines.push('', '🧾 Ajustes manuais considerados');
    summary.manualAdjustments.forEach((item) => {
      const sign = Number(item.points) >= 0 ? '+' : '';
      lines.push(`• ${item.display_name}: ${sign}${item.points} ponto(s) — ${item.reason}`);
    });
  }

  lines.push('', '📢 Recado do VAR: a semana acabou, mas a humilhação no ranking é eterna até a próxima rodada.');

  return lines.join('\n');
}

export async function getWeeklySummary({ now = new Date() } = {}) {
  const window = getWeeklyReportWindow(now);
  const periodParams = [env.timezone, window.startLocal, window.endLocal];

  const { rows: participants } = await query(
    `WITH active_users AS (
       SELECT DISTINCT v.user_id
       FROM votes v
       JOIN polls p ON p.id = v.poll_id
       JOIN matches m ON m.id = p.match_id
       WHERE (m.utc_date AT TIME ZONE $1) >= $2::timestamp
         AND (m.utc_date AT TIME ZONE $1) < $3::timestamp
         AND COALESCE(m.competition_code, '') <> 'TEST'
       UNION
       SELECT DISTINCT sp.user_id
       FROM score_predictions sp
       JOIN matches m ON m.id = sp.match_id
       WHERE (m.utc_date AT TIME ZONE $1) >= $2::timestamp
         AND (m.utc_date AT TIME ZONE $1) < $3::timestamp
         AND COALESCE(m.competition_code, '') <> 'TEST'
       UNION
       SELECT DISTINCT s.user_id
       FROM scores s
       JOIN matches m ON m.id = s.match_id
       WHERE (m.utc_date AT TIME ZONE $1) >= $2::timestamp
         AND (m.utc_date AT TIME ZONE $1) < $3::timestamp
         AND COALESCE(m.competition_code, '') <> 'TEST'
     ), score_stats AS (
       SELECT
         s.user_id,
         COALESCE(SUM(s.points), 0)::int AS score_points,
         COUNT(*) FILTER (WHERE s.score_type = 'RESULT')::int AS result_hits,
         COUNT(*) FILTER (WHERE s.score_type = 'EXACT_SCORE')::int AS exact_hits
       FROM scores s
       JOIN matches m ON m.id = s.match_id
       WHERE (m.utc_date AT TIME ZONE $1) >= $2::timestamp
         AND (m.utc_date AT TIME ZONE $1) < $3::timestamp
         AND COALESCE(m.competition_code, '') <> 'TEST'
       GROUP BY s.user_id
     ), manual_stats AS (
       SELECT
         u.id AS user_id,
         COALESCE(SUM(mpa.points), 0)::int AS manual_points
       FROM manual_point_adjustments mpa
       JOIN users_whatsapp u
         ON ${normalizeNameKeySql('u.name')} = mpa.normalized_name
         OR ${normalizeNameKeySql('u.whatsapp_id')} = mpa.normalized_name
       WHERE (mpa.adjusted_at AT TIME ZONE $1) >= $2::timestamp
         AND (mpa.adjusted_at AT TIME ZONE $1) < $3::timestamp
       GROUP BY u.id
     )
     SELECT
       u.id,
       COALESCE(u.name, u.whatsapp_id) AS name,
       COALESCE(ss.score_points, 0) + COALESCE(ms.manual_points, 0) AS week_points,
       COALESCE(ss.result_hits, 0) AS result_hits,
       COALESCE(ss.exact_hits, 0) AS exact_hits,
       COALESCE(ms.manual_points, 0) AS manual_points
     FROM users_whatsapp u
     LEFT JOIN score_stats ss ON ss.user_id = u.id
     LEFT JOIN manual_stats ms ON ms.user_id = u.id
     WHERE u.id IN (SELECT user_id FROM active_users)
        OR u.id IN (SELECT user_id FROM manual_stats)`,
    periodParams
  );

  const byPointsDesc = [...participants].sort((a, b) => Number(b.week_points) - Number(a.week_points) || String(a.name).localeCompare(String(b.name), 'pt-BR'));
  const byPointsAsc = [...participants].sort((a, b) => Number(a.week_points) - Number(b.week_points) || String(a.name).localeCompare(String(b.name), 'pt-BR'));
  const byResultHits = participants.filter((item) => Number(item.result_hits) > 0)
    .sort((a, b) => Number(b.result_hits) - Number(a.result_hits) || String(a.name).localeCompare(String(b.name), 'pt-BR'));
  const byExactHits = participants.filter((item) => Number(item.exact_hits) > 0)
    .sort((a, b) => Number(b.exact_hits) - Number(a.exact_hits) || String(a.name).localeCompare(String(b.name), 'pt-BR'));

  const { rows: manualAdjustments } = await query(
    `SELECT display_name, points, reason
     FROM manual_point_adjustments
     WHERE (adjusted_at AT TIME ZONE $1) >= $2::timestamp
       AND (adjusted_at AT TIME ZONE $1) < $3::timestamp
     ORDER BY created_at ASC`,
    periodParams
  );

  return {
    ...window,
    participants,
    topPoints: byPointsDesc.slice(0, 5),
    lowPoints: byPointsAsc.slice(0, 5),
    topResultHits: byResultHits.slice(0, 5),
    topExactScores: byExactHits.slice(0, 5),
    totalParticipants: participants.length,
    totalPoints: participants.reduce((sum, item) => sum + Number(item.week_points || 0), 0),
    totalResultHits: participants.reduce((sum, item) => sum + Number(item.result_hits || 0), 0),
    totalExactScores: participants.reduce((sum, item) => sum + Number(item.exact_hits || 0), 0),
    manualAdjustments
  };
}

export async function sendWeeklySummaryToChat(chatId = env.waha.chatId, { force = false } = {}) {
  const summary = await getWeeklySummary();

  if (!force && !isWeeklyReportTime(summary.local)) {
    return { sent: false, reason: 'Ainda não está na janela do resumo semanal.', weekStartDate: summary.weekStartDate };
  }

  const { rows: existing } = await query(
    'SELECT id, sent_at FROM weekly_reports WHERE week_start_date = $1 LIMIT 1',
    [summary.weekStartDate]
  );

  if (existing.length && !force) {
    return { sent: false, reason: 'Resumo semanal já enviado.', weekStartDate: summary.weekStartDate };
  }

  const { rows: pending } = await query(
    `SELECT m.id, m.home_team, m.away_team, m.utc_date, p.status AS poll_status
     FROM matches m
     LEFT JOIN polls p ON p.match_id = m.id AND p.status <> 'CANCELLED'
     WHERE (m.utc_date AT TIME ZONE $1) >= $2::timestamp
       AND (m.utc_date AT TIME ZONE $1) < $3::timestamp
       AND COALESCE(m.competition_code, '') <> 'TEST'
       AND (
         m.utc_date > now()
         OR p.status = 'OPEN'
       )
     ORDER BY m.utc_date ASC
     LIMIT 10`,
    [env.timezone, summary.startLocal, summary.endLocal]
  );

  if (pending.length && !force) {
    return {
      sent: false,
      reason: 'Ainda há jogo da semana pendente ou em aberto.',
      pending: pending.map((item) => `${item.home_team} x ${item.away_team}`)
    };
  }

  if (!summary.totalParticipants && !force) {
    return { sent: false, reason: 'Nenhum participante ativo na semana.', weekStartDate: summary.weekStartDate };
  }

  const text = buildWeeklySummaryMessage(summary);
  await sendText({ chatId, text });

  await query(
    `INSERT INTO weekly_reports (week_start_date, week_end_date, summary, sent_at)
     VALUES ($1, $2, $3::jsonb, now())
     ON CONFLICT (week_start_date) DO UPDATE SET
       week_end_date = EXCLUDED.week_end_date,
       summary = EXCLUDED.summary,
       sent_at = now()`,
    [summary.weekStartDate, summary.weekEndDate, JSON.stringify({ ...summary, local: undefined })]
  );

  return { sent: true, weekStartDate: summary.weekStartDate, summary };
}

export async function getRanking() {
  const { rows } = await query(
    `SELECT whatsapp_id, COALESCE(name, whatsapp_id) AS name, points
     FROM users_whatsapp
     ORDER BY points DESC, updated_at ASC
     LIMIT 50`
  );
  return rows;
}

export function formatRankingMessage(ranking) {
  if (!ranking || ranking.length === 0) {
    return '🏆 Ranking de pontos\n\nAinda ninguém pontuou.';
  }

  const lines = ranking.map((user, index) => {
    const isLast = ranking.length > 1 && index === ranking.length - 1;
    const medal = isLast
      ? '💀'
      : index === 0
        ? '🥇'
        : index === 1
          ? '🥈'
          : index === 2
            ? '🥉'
            : index === 3
              ? '🥤'
              : `${index + 1}.`;
    const pontos = Number(user.points) === 1 ? '1 ponto' : `${user.points} pontos`;
    return `${medal} ${user.name} — ${pontos}`;
  });

  return `🏆 Ranking de pontos\n\n${lines.join('\n')}`;
}

export async function sendRankingToChat(chatId = env.waha.chatId) {
  const ranking = await getRanking();
  const text = formatRankingMessage(ranking);
  await sendText({ chatId, text });
  return { sent: true, ranking };
}


function formatNameList(names = []) {
  if (!names.length) return '• Ninguém ainda';
  return names.map((name) => `• ${name}`).join('\n');
}

function formatScorePredictionLine(row) {
  return `• ${row.user_name}: ${row.home_team} ${row.home_score} x ${row.away_score} ${row.away_team}`;
}

async function findCurrentPollsForVotes(chatId = env.waha.chatId) {
  const { rows } = await query(
    `SELECT
       p.id,
       p.status AS poll_status,
       m.home_team,
       m.away_team,
       m.utc_date,
       m.status AS match_status
     FROM polls p
     JOIN matches m ON m.id = p.match_id
     WHERE p.chat_id = $1
       AND COALESCE(m.competition_code, '') <> 'TEST'
       AND p.status = 'OPEN'
       AND (
         -- Antes do jogo: permite consultar a enquete aberta dentro da janela de palpites.
         (
           now() >= COALESCE(p.poll_open_at, m.utc_date - interval '60 minutes')
           AND now() < m.utc_date
         )
         OR
         -- Durante ou logo após o jogo: mostra os votos enquanto a enquete ainda não foi apurada.
         -- Quando p.status vira SCORED, o !votos deixa de trazer esse jogo.
         (
           now() >= m.utc_date
           AND now() < m.utc_date + interval '4 hours'
         )
       )
     ORDER BY
       CASE
         WHEN now() >= m.utc_date AND now() < m.utc_date + interval '4 hours' THEN 0
         ELSE 1
       END,
       CASE WHEN m.utc_date <= now() THEN m.utc_date END DESC,
       m.utc_date ASC,
       m.id ASC`,
    [chatId]
  );

  return rows;
}

async function getVotesMessageForPoll(pollId) {
  const { rows } = await query(
    `SELECT
       p.id AS poll_id,
       p.status AS poll_status,
       m.home_team,
       m.away_team,
       m.utc_date,
       m.status AS match_status,
       m.raw,
       COALESCE(u.name, u.whatsapp_id) AS user_name,
       v.selected_result
     FROM polls p
     JOIN matches m ON m.id = p.match_id
     LEFT JOIN votes v ON v.poll_id = p.id
     LEFT JOIN users_whatsapp u ON u.id = v.user_id
     WHERE p.id = $1
     ORDER BY COALESCE(u.name, u.whatsapp_id) ASC NULLS LAST`,
    [pollId]
  );

  if (!rows.length) return null;

  const first = rows[0];
  const homeVotes = rows.filter((row) => row.selected_result === 'HOME').map((row) => row.user_name);
  const drawVotes = rows.filter((row) => row.selected_result === 'DRAW').map((row) => row.user_name);
  const awayVotes = rows.filter((row) => row.selected_result === 'AWAY').map((row) => row.user_name);

  const { rows: predictionRows } = await query(
    `SELECT
       COALESCE(u.name, u.whatsapp_id) AS user_name,
       s.home_score,
       s.away_score,
       m.home_team,
       m.away_team
     FROM score_predictions s
     JOIN users_whatsapp u ON u.id = s.user_id
     JOIN polls p ON p.id = s.poll_id
     JOIN matches m ON m.id = p.match_id
     WHERE s.poll_id = $1
     ORDER BY COALESCE(u.name, u.whatsapp_id) ASC`,
    [pollId]
  );

  const knockout = isKnockoutRaw(first.raw || {});

  const { rows: qualificationRows } = knockout ? await query(
    `SELECT
       COALESCE(u.name, u.whatsapp_id) AS user_name,
       q.qualified_result,
       m.home_team,
       m.away_team
     FROM qualification_predictions q
     JOIN users_whatsapp u ON u.id = q.user_id
     JOIN polls p ON p.id = q.poll_id
     JOIN matches m ON m.id = p.match_id
     WHERE q.poll_id = $1
     ORDER BY COALESCE(u.name, u.whatsapp_id) ASC`,
    [pollId]
  ) : { rows: [] };

  const kickoff = first.utc_date ? formatDateTimeBR(first.utc_date) : 'horário não informado';
  const statusLabel = isLiveStatus(first.match_status)
    ? `🔴 ${formatMatchStatusLabel(first.match_status)}`
    : formatPollStatusLabel(first.poll_status);

  const lines = [
    '📊 Consulta de votos e palpites',
    '',
    `⚽ ${first.home_team} x ${first.away_team}`,
    `🕒 Início: ${kickoff}`,
    `📌 Status: ${statusLabel}`,
    '',
    '🗳️ Votos da enquete:',
    '',
    `🏠 ${first.home_team}:`,
    formatNameList(homeVotes),
    '',
    '🤝 Empate:',
    formatNameList(drawVotes),
    '',
    `✈️ ${first.away_team}:`,
    formatNameList(awayVotes),
    '',
    knockout ? '🎯 Palpites de placar no tempo regular (90 min + prorrogação):' : '🎯 Palpites de placar:'
  ];

  if (!predictionRows.length) {
    lines.push('• Ninguém ainda');
  } else {
    predictionRows.forEach((row) => lines.push(formatScorePredictionLine(row)));
  }

  return lines.join('\n');
}

export async function getCurrentGameVotes(chatId = env.waha.chatId) {
  const polls = await findCurrentPollsForVotes(chatId);
  if (!polls.length) {
    return {
      found: false,
      pollIds: [],
      messages: [],
      message: 'Não encontrei jogo atual com votos ou palpites para consultar agora.'
    };
  }

  const messages = [];
  for (const poll of polls) {
    const text = await getVotesMessageForPoll(poll.id);
    if (text) messages.push(text);
  }

  if (!messages.length) {
    return {
      found: false,
      pollIds: polls.map((poll) => poll.id),
      messages: [],
      message: 'Não encontrei votos ou palpites para os jogos atuais.'
    };
  }

  return {
    found: true,
    pollIds: polls.map((poll) => poll.id),
    messages,
    message: messages.join('\n\n━━━━━━━━━━━━\n\n')
  };
}

export async function sendCurrentVotesToChat(chatId = env.waha.chatId) {
  const result = await getCurrentGameVotes(chatId);
  await sendText({ chatId, text: result.message });
  return { sent: true, ...result };
}

export async function getPollVotes(pollId) {
  const { rows } = await query(
    `SELECT
       p.id AS poll_id,
       p.question,
       p.status,
       p.whatsapp_poll_id,
       p.chat_id,
       m.home_team,
       m.away_team,
       m.utc_date AS kickoff,
       m.status AS match_status,
       m.raw,
       COALESCE(u.name, u.whatsapp_id) AS user_name,
       u.whatsapp_id,
       v.selected_option,
       v.selected_result,
       to_timestamp(v.vote_timestamp) AS voted_at,
       v.updated_at
     FROM polls p
     JOIN matches m ON m.id = p.match_id
     LEFT JOIN votes v ON v.poll_id = p.id
     LEFT JOIN users_whatsapp u ON u.id = v.user_id
     WHERE p.id = $1
     ORDER BY v.vote_timestamp ASC NULLS LAST`,
    [pollId]
  );

  if (rows.length === 0) return null;

  const first = rows[0];
  return {
    pollId: first.poll_id,
    whatsappPollId: first.whatsapp_poll_id,
    chatId: first.chat_id,
    question: first.question,
    status: first.status,
    match: `${first.home_team} x ${first.away_team}`,
    kickoff: first.kickoff,
    matchStatus: first.match_status,
    votes: rows
      .filter((row) => row.whatsapp_id)
      .map((row) => ({
        userName: row.user_name,
        whatsappId: row.whatsapp_id,
        selectedOption: row.selected_option,
        selectedResult: row.selected_result,
        votedAt: row.voted_at,
        updatedAt: row.updated_at
      }))
  };
}


export function formatPrizesMessage() {
  return [
    '🏆 Premiação oficial da Bet',
    '',
    '🥇 1º lugar: 1 Coca-Cola 600ml com figurinha',
    '🥈 2º lugar: 1 figurinha da Coca',
    '🥉 3º lugar: 1 Coca-Cola 600ml sem rótulo',
    '💀 Último lugar: 1 vibrador a pilhas'
  ].join('\n');
}

export async function sendPrizesToChat(chatId = env.waha.chatId) {
  const text = formatPrizesMessage();
  await sendText({ chatId, text });
  return { sent: true };
}

function normalizeDigits(value) {
  return String(value || '').replace(/\D/g, '');
}

function isAuthorizedAdminId(whatsappId) {
  const configuredId = String(env.admin?.whatsappId || '').trim();
  const configuredNumber = normalizeDigits(env.admin?.whatsappNumber || '');
  const senderId = String(whatsappId || '').trim();
  const senderDigits = normalizeDigits(senderId);

  if (configuredId && senderId === configuredId) return true;
  if (!configuredNumber || !senderDigits) return false;
  return senderDigits.endsWith(configuredNumber);
}

export async function getMyPoints(whatsappId) {
  if (!whatsappId) return { found: false, message: 'Não consegui identificar quem enviou a mensagem.' };

  const { rows } = await query(
    `SELECT
       u.id,
       u.whatsapp_id,
       COALESCE(u.name, u.whatsapp_id) AS name,
       u.points,
       COUNT(s.id) FILTER (WHERE s.score_type = 'RESULT' AND s.points > 0) AS result_hits,
       COUNT(s.id) FILTER (WHERE s.score_type = 'EXACT_SCORE' AND s.points > 0) AS exact_hits,
       COALESCE(SUM(s.points) FILTER (WHERE s.score_type IN ('RESULT','EXACT_SCORE')), 0) AS official_points
     FROM users_whatsapp u
     LEFT JOIN scores s ON s.user_id = u.id
     WHERE u.whatsapp_id = $1
     GROUP BY u.id, u.whatsapp_id, u.name, u.points`,
    [whatsappId]
  );

  if (rows.length === 0) {
    return { found: false, message: 'Você ainda não apareceu no ranking. Envie !nome Seu Nome ou participe de uma enquete.' };
  }

  const user = rows[0];
  const text = [
    '📊 Seus pontos',
    '',
    `👤 ${user.name}`,
    `🏆 Pontos: ${user.points}`,
    `✅ Acertos de resultado: ${user.result_hits}`,
    `🎯 Placares exatos: ${user.exact_hits}`
  ].join('\n');

  return { found: true, user, message: text };
}

export async function sendMyPointsToChat({ chatId = env.waha.chatId, whatsappId }) {
  const result = await getMyPoints(whatsappId);
  await sendText({ chatId, text: result.message });
  return { sent: true, ...result };
}

export async function getMyPredictions(whatsappId) {
  if (!whatsappId) return { found: false, message: 'Não consegui identificar quem enviou a mensagem.' };

  const { rows } = await query(
    `WITH ref AS (
       SELECT CASE
         WHEN EXTRACT(HOUR FROM now() AT TIME ZONE $2) < 2
           THEN ((now() AT TIME ZONE $2)::date - interval '1 day')::date
         ELSE (now() AT TIME ZONE $2)::date
       END AS report_date
     )
     SELECT
       COALESCE(u.name, u.whatsapp_id) AS user_name,
       m.home_team,
       m.away_team,
       m.utc_date,
       p.status AS poll_status,
       sp.home_score,
       sp.away_score,
       ref.report_date
     FROM score_predictions sp
     JOIN users_whatsapp u ON u.id = sp.user_id
     JOIN matches m ON m.id = sp.match_id
     JOIN polls p ON p.id = sp.poll_id
     CROSS JOIN ref
     WHERE u.whatsapp_id = $1
       AND COALESCE(m.competition_code, '') <> 'TEST'
       AND m.utc_date >= ((ref.report_date::timestamp) AT TIME ZONE $2)
       AND m.utc_date < (((ref.report_date::timestamp) + interval '1 day 2 hours') AT TIME ZONE $2)
     ORDER BY m.utc_date ASC`,
    [whatsappId, env.timezone]
  );

  const reportDate = rows[0]?.report_date
    ? new Date(rows[0].report_date).toISOString().slice(0, 10)
    : null;

  if (rows.length === 0) {
    return {
      found: false,
      message: '🎯 Seus palpites do dia\n\nVocê ainda não enviou palpites para os jogos da janela atual.\n\nJanela considerada: jogos de hoje até 02:00 da manhã.'
    };
  }

  const lines = rows.map((row, index) => {
    const status = row.poll_status === 'SCORED' ? 'apurado' : 'em aberto';
    return `${index + 1}. ${formatKickoffBR(row.utc_date)} — ${row.home_team} ${row.home_score} x ${row.away_score} ${row.away_team} (${status})`;
  });

  return {
    found: true,
    predictions: rows,
    message: [
      '🎯 Seus palpites do dia',
      reportDate ? `📅 Janela: ${reportDate} até 02:00 da manhã` : '📅 Janela: hoje até 02:00 da manhã',
      '',
      ...lines
    ].join('\n')
  };
}

export async function sendMyPredictionsToChat({ chatId = env.waha.chatId, whatsappId }) {
  const result = await getMyPredictions(whatsappId);
  await sendText({ chatId, text: result.message });
  return { sent: true, ...result };
}

function parseAdjustPointsCommand(text) {
  const cleaned = String(text || '').replace(/^(!ajustarpontos|\/ajustarpontos)\s+/i, '').trim();
  const match = cleaned.match(/^(.+?)\s+([+-]\d+)\s*$/);
  if (!match) return null;
  return {
    name: match[1].trim(),
    delta: Number(match[2])
  };
}

export async function adjustUserPointsByCommand({ requesterWhatsappId, text }) {
  if (!isAuthorizedAdminId(requesterWhatsappId)) {
    return { allowed: false, adjusted: false, message: '⛔ Comando restrito.' };
  }

  const parsed = parseAdjustPointsCommand(text);
  if (!parsed || !Number.isInteger(parsed.delta) || parsed.delta === 0) {
    return {
      allowed: true,
      adjusted: false,
      message: 'Use assim: !ajustarpontos Nome +1\nExemplo: !ajustarpontos LiizicaBet +1'
    };
  }

  const { rows: matches } = await query(
    `SELECT id, whatsapp_id, COALESCE(name, whatsapp_id) AS name, points
     FROM users_whatsapp
     WHERE name ILIKE $1 OR whatsapp_id ILIKE $1
     ORDER BY
       CASE WHEN name ILIKE $2 THEN 0 ELSE 1 END,
       points DESC,
       name
     LIMIT 5`,
    [`%${parsed.name}%`, parsed.name]
  );

  if (matches.length === 0) {
    return { allowed: true, adjusted: false, message: `Não encontrei usuário com: ${parsed.name}` };
  }

  if (matches.length > 1) {
    const options = matches.map((user) => `• id ${user.id}: ${user.name} — ${user.points} pts`);
    return {
      allowed: true,
      adjusted: false,
      message: ['Encontrei mais de um usuário. Seja mais específico:', '', ...options].join('\n')
    };
  }

  const target = matches[0];
  const before = Number(target.points || 0);
  const after = before + parsed.delta;

  const { rows } = await query(
    `UPDATE users_whatsapp
     SET points = points + $2, updated_at = now()
     WHERE id = $1
     RETURNING id, whatsapp_id, COALESCE(name, whatsapp_id) AS name, points`,
    [target.id, parsed.delta]
  );

  const updated = rows[0];
  const sign = parsed.delta > 0 ? `+${parsed.delta}` : `${parsed.delta}`;

  return {
    allowed: true,
    adjusted: true,
    user: updated,
    message: [
      '✅ Pontuação ajustada',
      '',
      `👤 ${updated.name}`,
      `Ajuste: ${sign}`,
      `Antes: ${before}`,
      `Agora: ${after}`
    ].join('\n')
  };
}

export async function sendDueTenMinuteReminders(chatId = env.waha.chatId) {
  const { rows: polls } = await query(
    `SELECT
       p.id AS poll_id,
       m.id AS match_id,
       m.home_team,
       m.away_team,
       m.utc_date AS kickoff
     FROM polls p
     JOIN matches m ON m.id = p.match_id
     WHERE p.chat_id = $1
       AND p.status = 'OPEN'
       AND COALESCE(m.competition_code, '') <> 'TEST'
       AND p.reminder_10_sent_at IS NULL
       AND now() >= m.utc_date - interval '10 minutes'
       AND now() < m.utc_date
     ORDER BY m.utc_date ASC`,
    [chatId]
  );

  const sent = [];
  for (const poll of polls) {
    await sendText({
      chatId,
      text: [
        '⏰ Faltam 10 minutos!',
        '',
        `⚽ ${poll.home_team} x ${poll.away_team}`,
        `🕓 Início: ${formatKickoffBR(poll.kickoff)}`,
        '',
        'Última chance para votar na enquete e mandar o palpite:',
        '🎯 !palpite 2x1'
      ].join('\n')
    });

    await query(
      `UPDATE polls
       SET reminder_10_sent_at = now()
       WHERE id = $1
         AND reminder_10_sent_at IS NULL`,
      [poll.poll_id]
    );

    sent.push({
      pollId: poll.poll_id,
      matchId: poll.match_id,
      match: `${poll.home_team} x ${poll.away_team}`,
      kickoff: poll.kickoff
    });
  }

  return { checked: polls.length, sent };
}


// Compatibilidade com versões anteriores que importavam este nome.
export const sendStartedMatchVoteSummaries = sendStartedMatchNotifications;
