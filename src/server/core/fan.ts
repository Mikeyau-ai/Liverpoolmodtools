/**
 * Fan features stored in Redis: Community Ratings (rate Liverpool's players
 * after full time), the Who wins? poll, Remind Me, and the exact-score
 * predictor with its season-long table.
 */
import { cache, redis } from '@devvit/web/server';
import type {
  CommunityRatings,
  Lineup,
  Prediction,
  PredictionChoice,
  PredictorLeague,
  RatedPlayer,
  ScorePick,
} from '../../shared/api.ts';
import { isValidPick, pickMotm, pointsFor, seasonOf } from './fanrules.ts';
import { REMINDER_LEAD, VOTING_LOCK } from './timing.ts';

/** Ratings stay open this long after kickoff. */
const RATING_WINDOW = 7 * 24 * 3_600_000;

const rateKey = (id: string) => `lfc:rate:${id}`; // hash: "<jersey>:s" sum, "<jersey>:n" count, "_voters"
const rateUsersKey = (id: string) => `lfc:rate:${id}:u`; // hash: userId -> JSON of their ratings
const pickKey = (id: string) => `lfc:pick:${id}`; // hash: userId -> "h-a"
const pickNamesKey = (id: string) => `lfc:pick:${id}:names`; // hash: userId -> username
const pickPointsKey = (id: string) => `lfc:pick:${id}:pts`; // hash: userId -> points, after scoring
const SCORED_KEY = 'lfc:pick:scored'; // hash: eventId -> '1'
const leagueKey = (season: string) => `lfc:league:${season}`; // sorted set: userId -> points
const leagueNamesKey = (season: string) => `lfc:league:${season}:names`;

// ---------------------------------------------------------------- Community Ratings

/** Liverpool's players who played: the starting XI plus subs who came on. */
export function ratedPlayers(lineups: Lineup[]): Omit<RatedPlayer, 'avg' | 'votes'>[] {
  const lfc = lineups.find((l) => /liverpool/i.test(l.team));
  if (!lfc) return [];
  return [...lfc.starters, ...lfc.subs.filter((s) => s.subbedIn)].map((p) => ({
    jersey: p.jersey,
    name: p.name,
    position: p.position,
  }));
}

/** True while fans may rate this match: finished, and within a week of kickoff. */
const ratingOpen = (state: string, kickoff: string) =>
  state === 'post' && Date.now() < Date.parse(kickoff) + RATING_WINDOW;

/** Community averages, Man of the Match, and this viewer's own ratings. */
export async function getRatings(
  eventId: string,
  lineups: Lineup[],
  matchState: string,
  kickoff: string,
  userId?: string
): Promise<CommunityRatings> {
  const [totals, mineRaw] = await Promise.all([
    redis.hGetAll(rateKey(eventId)),
    userId ? redis.hGet(rateUsersKey(eventId), userId) : Promise.resolve(undefined),
  ]);
  const voters = Number(totals._voters ?? 0);
  const base = ratedPlayers(lineups);
  const counted = base.map((p) => ({
    jersey: p.jersey,
    sum: Number(totals[`${p.jersey}:s`] ?? 0),
    votes: Number(totals[`${p.jersey}:n`] ?? 0),
  }));
  const players: RatedPlayer[] = base.map((p, i) => {
    const c = counted[i]!;
    return { ...p, votes: c.votes, avg: c.votes ? Math.round((c.sum / c.votes) * 10) / 10 : null };
  });
  return {
    open: ratingOpen(matchState, kickoff),
    players,
    voters,
    mine: mineRaw ? (JSON.parse(mineRaw) as Record<string, number>) : null,
    motm: pickMotm(counted, voters),
  };
}

/**
 * Saves one fan's ratings (once per match). Ignores unknown players and
 * values outside 1–10. Returns an error message, or null on success.
 */
export async function submitRatings(
  eventId: string,
  lineups: Lineup[],
  matchState: string,
  kickoff: string,
  userId: string,
  ratings: Record<string, unknown>
): Promise<string | null> {
  if (!ratingOpen(matchState, kickoff)) return 'Rating opens at full time';
  const valid = new Set(ratedPlayers(lineups).map((p) => p.jersey));
  const clean: Record<string, number> = {};
  for (const [jersey, v] of Object.entries(ratings)) {
    const n = Number(v);
    if (valid.has(jersey) && Number.isInteger(n) && n >= 1 && n <= 10) clean[jersey] = n;
  }
  if (!Object.keys(clean).length) return 'Rate at least one player';
  // hSetNX: the first submission sticks, even if the fan double-taps.
  const first = await redis.hSetNX(rateUsersKey(eventId), userId, JSON.stringify(clean));
  if (!first) return 'You have already rated this match';
  for (const [jersey, n] of Object.entries(clean)) {
    await redis.hIncrBy(rateKey(eventId), `${jersey}:s`, n);
    await redis.hIncrBy(rateKey(eventId), `${jersey}:n`, 1);
  }
  await redis.hIncrBy(rateKey(eventId), '_voters', 1);
  return null;
}

// ---------------------------------------------------------------- Who wins? votes and Remind Me

const predCountKey = (id: string) => `lfc:pred:${id}`;
const predVoteKey = (id: string) => `lfc:predvote:${id}`;

/** Current prediction tallies and this user's vote. */
export async function getPrediction(eventId: string, kickoff: string, userId?: string): Promise<Prediction> {
  const [counts, myVote] = await Promise.all([
    redis.hGetAll(predCountKey(eventId)),
    userId ? redis.hGet(predVoteKey(eventId), userId) : Promise.resolve(undefined),
  ]);
  return {
    home: Number(counts.home ?? 0),
    draw: Number(counts.draw ?? 0),
    away: Number(counts.away ?? 0),
    myVote: (myVote as PredictionChoice | undefined) ?? null,
    locked: Date.now() > Date.parse(kickoff) - VOTING_LOCK,
  };
}

/** Records one vote per user; rejected once locked. */
export async function vote(
  eventId: string,
  kickoff: string,
  userId: string,
  choice: PredictionChoice
): Promise<Prediction> {
  if (Date.now() > Date.parse(kickoff) - VOTING_LOCK) {
    return getPrediction(eventId, kickoff, userId);
  }
  // hSetNX makes the first vote stick even if the user double-taps.
  const first = await redis.hSetNX(predVoteKey(eventId), userId, choice);
  if (first) await redis.hIncrBy(predCountKey(eventId), choice, 1);
  return getPrediction(eventId, kickoff, userId);
}

/** Redis hash of usernames who tapped "Remind Me" for a fixture. */
const remindKey = (eventId: string) => `lfc:remind:${eventId}`;

/** Usernames to DM before kickoff. */
export const getReminderNames = async (eventId: string): Promise<string[]> =>
  Object.keys(await redis.hGetAll(remindKey(eventId)));

/** True when this fan has asked for a reminder. */
export const isReminded = async (eventId: string, username: string): Promise<boolean> =>
  Boolean(await redis.hGet(remindKey(eventId), username));

/** Toggles a "Remind Me" request; returns the new state. Too late once the DM window passed. */
export async function toggleReminder(eventId: string, kickoff: string, username: string): Promise<boolean> {
  const key = remindKey(eventId);
  if (await redis.hGet(key, username)) {
    await redis.hDel(key, [username]);
    return false;
  }
  if (Date.now() > Date.parse(kickoff) - REMINDER_LEAD) return false;
  await redis.hSet(key, { [username]: '1' });
  return true;
}

// ---------------------------------------------------------------- score predictor

/** This viewer's score pick and, once the match is scored, their points. */
export async function getPick(eventId: string, userId?: string): Promise<ScorePick> {
  if (!userId) return { mine: null, points: null };
  const [mine, pts] = await Promise.all([
    redis.hGet(pickKey(eventId), userId),
    redis.hGet(pickPointsKey(eventId), userId),
  ]);
  return { mine: mine ?? null, points: pts === undefined || pts === null ? null : Number(pts) };
}

/**
 * Records a fan's exact-score pick (once, until 5 min before kickoff), which
 * also counts as their Who wins? vote.
 * Returns an error message, or null on success.
 */
export async function submitPick(
  eventId: string,
  kickoff: string,
  userId: string,
  username: string,
  pick: string
): Promise<string | null> {
  if (!isValidPick(pick)) return 'Pick a score from 0 to 9 for each side';
  if (Date.now() > Date.parse(kickoff) - VOTING_LOCK) return 'Predictions are closed';
  const first = await redis.hSetNX(pickKey(eventId), userId, pick);
  if (!first) return 'You have already predicted this match';
  await redis.hSet(pickNamesKey(eventId), { [userId]: username });
  const [h, a] = pick.split('-').map(Number) as [number, number];
  await vote(eventId, kickoff, userId, h > a ? 'home' : h < a ? 'away' : 'draw');
  return null;
}

/**
 * Scores every pick for a finished match into the season table. Runs once per
 * match (guarded), so a repeated full-time job can't double-award points.
 */
export async function scorePicks(
  eventId: string,
  kickoff: string,
  homeScore: number,
  awayScore: number
): Promise<number> {
  const claimed = await redis.hSetNX(SCORED_KEY, eventId, '1');
  if (!claimed) return 0;
  const season = seasonOf(kickoff);
  const [picks, names] = await Promise.all([
    redis.hGetAll(pickKey(eventId)),
    redis.hGetAll(pickNamesKey(eventId)),
  ]);
  const entries = Object.entries(picks);
  for (const [userId, pick] of entries) {
    const pts = pointsFor(pick, homeScore, awayScore);
    await redis.hSet(pickPointsKey(eventId), { [userId]: String(pts) });
    // zIncrBy with 0 still adds the fan to the table, so taking part counts.
    await redis.zIncrBy(leagueKey(season), userId, pts);
    if (names[userId]) await redis.hSet(leagueNamesKey(season), { [userId]: names[userId] });
  }
  return entries.length;
}

/** Season predictor table: top 10 (cached a minute) plus this viewer's rank. */
export async function getLeague(kickoff: string, userId?: string): Promise<PredictorLeague> {
  const season = seasonOf(kickoff);
  const top = await cache(
    async () => {
      const rows = await redis.zRange(leagueKey(season), 0, 9, { by: 'rank', reverse: true });
      const names = rows.length
        ? await redis.hMGet(leagueNamesKey(season), rows.map((r) => r.member))
        : [];
      return rows.map((r, i) => ({ name: names[i] ?? 'unknown', points: r.score }));
    },
    { key: `lfc:league:top:${season}`, ttl: 60 }
  );
  let me: PredictorLeague['me'] = null;
  if (userId) {
    const [score, ascRank, size] = await Promise.all([
      redis.zScore(leagueKey(season), userId),
      redis.zRank(leagueKey(season), userId),
      redis.zCard(leagueKey(season)),
    ]);
    if (score !== undefined && ascRank !== undefined) me = { rank: size - ascRank, points: score };
  }
  return { season, top, me };
}
