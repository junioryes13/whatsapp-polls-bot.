import axios from 'axios';
import { env } from '../config/env.js';
import { todayISODate, addDaysISODate, addDaysToISODate, localISODateFromUTC } from '../utils/date.js';
import { translateTeamName, translateCompetitionName } from '../utils/teamNames.js';

const client = axios.create({
  baseURL: env.footballData.baseUrl,
  timeout: 20000,
  headers: {
    'X-Auth-Token': env.footballData.token
  }
});

function normalizeMatch(match) {
  return {
    externalMatchId: String(match.id),
    competitionCode: match.competition?.code || null,
    competitionName: translateCompetitionName(match.competition?.name || null),
    homeTeam: translateTeamName(match.homeTeam?.name || 'Mandante'),
    awayTeam: translateTeamName(match.awayTeam?.name || 'Visitante'),
    utcDate: match.utcDate,
    status: match.status,
    homeScore: match.score?.fullTime?.home ?? null,
    awayScore: match.score?.fullTime?.away ?? null,
    raw: match
  };
}

export function getSimpleResult(homeScore, awayScore) {
  if (homeScore === null || homeScore === undefined || awayScore === null || awayScore === undefined) return null;
  if (homeScore > awayScore) return 'HOME';
  if (homeScore < awayScore) return 'AWAY';
  return 'DRAW';
}

async function getMatchesByCompetitionAndDateRange(competitionCode, dateFrom, dateTo) {
  const code = String(competitionCode || '').trim().toUpperCase();
  const params = { dateFrom, dateTo };
  const { data } = await client.get(`/competitions/${code}/matches`, { params });
  return (data.matches || []).map(normalizeMatch);
}

async function getMatchesByCompetitionAndDate(competitionCode, date) {
  return getMatchesByCompetitionAndDateRange(competitionCode, date, date);
}

function uniqueMatches(matches) {
  const uniqueById = new Map();
  for (const match of matches) {
    uniqueById.set(match.externalMatchId, match);
  }
  return Array.from(uniqueById.values());
}

export async function getMatchesByDateRange(dateFrom, dateTo) {
  if (env.footballData.competitions.length > 0) {
    const results = await Promise.allSettled(
      env.footballData.competitions.map((competitionCode) =>
        getMatchesByCompetitionAndDateRange(competitionCode, dateFrom, dateTo)
      )
    );

    const rejected = results.filter((result) => result.status === 'rejected');
    if (rejected.length === results.length) {
      throw rejected[0].reason;
    }

    const matches = results
      .filter((result) => result.status === 'fulfilled')
      .flatMap((result) => result.value);

    return uniqueMatches(matches);
  }

  const params = { dateFrom, dateTo };
  const { data } = await client.get('/matches', { params });
  return (data.matches || []).map(normalizeMatch);
}

export async function getMatchesForLocalDate(date = todayISODate(env.timezone)) {
  // A API filtra por data UTC. Buscamos o dia local e o dia UTC seguinte,
  // depois filtramos pelo fuso configurado para pegar jogos noturnos do Brasil.
  const dateTo = addDaysToISODate(date, 1);
  const matches = await getMatchesByDateRange(date, dateTo);
  return matches
    .filter((match) => localISODateFromUTC(match.utcDate, env.timezone) === date)
    .sort((a, b) => new Date(a.utcDate) - new Date(b.utcDate));
}

export async function getMatchesByDate(date = todayISODate(env.timezone)) {
  if (env.footballData.competitions.length > 0) {
    const results = await Promise.allSettled(
      env.footballData.competitions.map((competitionCode) =>
        getMatchesByCompetitionAndDate(competitionCode, date)
      )
    );

    const rejected = results.filter((result) => result.status === 'rejected');
    if (rejected.length === results.length) {
      throw rejected[0].reason;
    }

    const matches = results
      .filter((result) => result.status === 'fulfilled')
      .flatMap((result) => result.value);

    return uniqueMatches(matches);
  }

  const params = { dateFrom: date, dateTo: date };
  const { data } = await client.get('/matches', { params });
  return (data.matches || []).map(normalizeMatch);
}

export async function getMatchById(externalMatchId) {
  const { data } = await client.get(`/matches/${externalMatchId}`);
  return normalizeMatch(data.match || data);
}

export async function getTodayMatchesAndFirstTomorrow() {
  const today = todayISODate(env.timezone);
  const tomorrow = addDaysISODate(1, env.timezone);
  const dayAfterTomorrow = addDaysISODate(2, env.timezone);

  // A football-data.org filtra por data UTC. Por isso, quando olhamos pelo fuso
  // America/Sao_Paulo, um jogo de hoje à noite pode estar em amanhã no UTC.
  // Buscamos uma janela maior e depois filtramos pelo dia local do jogo.
  const matches = await getMatchesByDateRange(today, dayAfterTomorrow);

  const todayMatches = matches.filter((match) => localISODateFromUTC(match.utcDate, env.timezone) === today);
  const tomorrowMatches = matches.filter((match) => localISODateFromUTC(match.utcDate, env.timezone) === tomorrow);

  const sortedToday = todayMatches.sort((a, b) => new Date(a.utcDate) - new Date(b.utcDate));
  const sortedTomorrow = tomorrowMatches.sort((a, b) => new Date(a.utcDate) - new Date(b.utcDate));

  return {
    today,
    tomorrow,
    todayMatches: sortedToday,
    firstTomorrowMatch: sortedTomorrow[0] || null,
    tomorrowMatchesCount: sortedTomorrow.length
  };
}

export async function getNextMatch() {
  const today = todayISODate(env.timezone);
  const dateTo = addDaysISODate(7, env.timezone);
  const now = Date.now();

  const matches = await getMatchesByDateRange(today, dateTo);

  return matches
    .filter((match) => ['SCHEDULED', 'TIMED'].includes(match.status))
    .filter((match) => new Date(match.utcDate).getTime() > now)
    .sort((a, b) => new Date(a.utcDate) - new Date(b.utcDate))[0] || null;
}

export async function getCompetitionStandings(competitionCode = 'WC') {
  const code = String(competitionCode || 'WC').trim().toUpperCase();
  const { data } = await client.get(`/competitions/${code}/standings`);

  return (data.standings || []).map((standing) => ({
    stage: standing.stage || null,
    type: standing.type || null,
    group: standing.group || null,
    table: (standing.table || []).map((item) => ({
      position: item.position,
      teamName: translateTeamName(item.team?.name || 'Time'),
      playedGames: item.playedGames ?? 0,
      won: item.won ?? 0,
      draw: item.draw ?? 0,
      lost: item.lost ?? 0,
      points: item.points ?? 0,
      goalsFor: item.goalsFor ?? 0,
      goalsAgainst: item.goalsAgainst ?? 0,
      goalDifference: item.goalDifference ?? 0
    }))
  }));
}

export async function getCompetitionScorers(competitionCode = 'WC', limit = 10) {
  const code = String(competitionCode || 'WC').trim().toUpperCase();
  const { data } = await client.get(`/competitions/${code}/scorers`, { params: { limit } });

  return (data.scorers || []).map((item, index) => ({
    position: index + 1,
    playerName: item.player?.name || 'Jogador',
    teamName: translateTeamName(item.team?.name || 'Time'),
    goals: item.goals ?? 0,
    assists: item.assists ?? null,
    penalties: item.penalties ?? null
  }));
}

