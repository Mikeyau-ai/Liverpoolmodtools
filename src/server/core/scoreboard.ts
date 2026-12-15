/**
 * Data behind the interactive scoreboard / match centre: cached ESPN reads,
 * thread links, predictions and "Remind Me".
 */
import { cache, redis } from '@devvit/web/server';
import type {
  MatchCard,
  MatchCenterResponse,
  Prediction,
  PredictionChoice,
  ScoreboardResponse,
} from '../../shared/api.ts';
import { BASE, getJson, LIVERPOOL_TEAM_ID } from './espn.ts';
import {
  cardFromScheduleEvent,
  cardFromSummary,
  parseFeed,
  parseForm,
  parseHeadToHead,
  parseLineups,
  parseStats,
  parseStandings,
  parseSummaryTab,
} from './live.ts';
import { getConfig } from './config.ts';
import { getLeague, getPick, getRatings } from './fan.ts';
import { getState, remindKey } from './matchday.ts';
import { REMINDER_LEAD } from './timing.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

/** Competitions whose result lists we merge for "recent results" (ESPN has no all-comps results feed). */
const RESULT_LEAGUES = ['eng.1', 'uefa.champions', 'uefa.europa', 'eng.fa', 'eng.league_cup', 'eng.charity'];

/** Seconds to cache match-centre data; ≈ Global Scoreboard's 20s live refresh. */
const LIVE_TTL = 20;
/** Seconds to cache fixture/result lists. */
const LIST_TTL = 300;
/** Voting closes this long before kickoff. */
const PREDICTION_LOCK = 5 * 60_000;

/** Match-centre fields that are the same for every viewer (safe to share-cache). */
type SharedCenter = Omit<
  MatchCenterResponse,
  'prediction' | 'reminded' | 'loggedIn' | 'features' | 'ratings' | 'pick' | 'league'
>;

/** Seconds to cache the fallback Premier League table. */
const TABLE_TTL = 3600;

/** Premier League table, used for cup ties (their summaries carry no table). */
async function getPremierLeagueTable() {
  return cache(
    async () => parseStandings(await getJson('https://site.api.espn.com/apis/v2/sports/soccer/eng.1/standings')),
    { key: 'lfc:sb:pltable', ttl: TABLE_TTL }
  );
}

/** Upcoming fixtures (all competitions) as cards, cached. */
async function getUpcomingCards(): Promise<MatchCard[]> {
  return cache(
    async () => {
      const d = (await getJson(
        `${BASE}/all/teams/${LIVERPOOL_TEAM_ID}/schedule?fixture=true`
      )) as Loose;
      return (d.events ?? []).map(cardFromScheduleEvent) as MatchCard[];
    },
    { key: 'lfc:sb:upcoming', ttl: LIST_TTL }
  );
}

/** Most recent completed results across competitions, cached. */
async function getResultCards(): Promise<MatchCard[]> {
  return cache(
    async () => {
      const lists = await Promise.all(
        RESULT_LEAGUES.map((slug) =>
          getJson(`${BASE}/${slug}/teams/${LIVERPOOL_TEAM_ID}/schedule`)
            .then((d) => ((d as Loose).events ?? []).map(cardFromScheduleEvent) as MatchCard[])
            // A competition Liverpool isn't in this season can 404 — ignore it.
            .catch(() => [] as MatchCard[])
        )
      );
      const byId = new Map(lists.flat().map((c) => [c.eventId, c]));
      return [...byId.values()]
        .filter((c) => c.state === 'post')
        .sort((a, b) => b.kickoff.localeCompare(a.kickoff))
        .slice(0, 5);
    },
    { key: 'lfc:sb:results', ttl: LIST_TTL }
  );
}

/** Raw summary → everything in the match centre except per-user fields, cached ~20s. */
async function getSharedCenter(eventId: string, leagueSlug: string): Promise<SharedCenter> {
  return cache(
    async () => {
      const d = (await getJson(
        `${BASE}/${leagueSlug}/summary?event=${encodeURIComponent(eventId)}`
      )) as Loose;
      const card = cardFromSummary(eventId, leagueSlug, d);
      const { stats, possession } = parseStats(d, card.home.id);
      return {
        type: 'match' as const,
        card,
        venue: d.gameInfo?.venue?.fullName ?? '',
        summary: parseSummaryTab(d),
        feed: parseFeed(d),
        stats,
        possession,
        lineups: parseLineups(d, card.home.id, {
          [card.home.id]: card.home.color,
          [card.away.id]: card.away.color,
        }),
        form: parseForm(d),
        h2h: parseHeadToHead(d),
        table: parseStandings(d),
      };
    },
    { key: `lfc:sb:center:${eventId}`, ttl: LIVE_TTL }
  );
}

/** Adds the app's posted thread links to a card. */
async function withThreads(card: MatchCard): Promise<MatchCard> {
  const state = await getState(card.eventId);
  if (!state) return card;
  return {
    ...card,
    threads: {
      ...(state.posts.pre && { pre: state.posts.pre.url }),
      ...(state.posts.match && { match: state.posts.match.url }),
      ...(state.posts.post && { post: state.posts.post.url }),
    },
  };
}

/** True when a fixture is (or may be) in progress, so its card needs live data. */
function maybeLive(card: MatchCard, now: number): boolean {
  const k = Date.parse(card.kickoff);
  return card.state === 'in' || (now > k - 15 * 60_000 && now < k + 3 * 3_600_000);
}

/** Scoreboard: last 5 results + next 8 fixtures, with live scores overlaid. */
export async function getScoreboard(): Promise<ScoreboardResponse> {
  const now = Date.now();
  const [results, upcoming] = await Promise.all([getResultCards(), getUpcomingCards()]);
  const fresh = await Promise.all(
    upcoming.slice(0, 8).map(async (card) => {
      if (!maybeLive(card, now)) return card;
      // Schedule feed lags during games; the summary is the live source.
      return getSharedCenter(card.eventId, card.leagueSlug)
        .then((c) => c.card)
        .catch(() => card);
    })
  );
  // A match that just finished drops out of "upcoming" into results.
  const finished = fresh.filter((c) => c.state === 'post');
  const stillUpcoming = fresh.filter((c) => c.state !== 'post');
  const allResults = [...finished, ...results.filter((r) => !finished.some((f) => f.eventId === r.eventId))]
    .sort((a, b) => b.kickoff.localeCompare(a.kickoff))
    .slice(0, 5);
  return {
    type: 'scoreboard',
    results: await Promise.all(allResults.map(withThreads)),
    upcoming: await Promise.all(stillUpcoming.map(withThreads)),
    anyLive: stillUpcoming.some((c) => c.state === 'in'),
  };
}

const predCountKey = (id: string) => `lfc:pred:${id}`;
const predVoteKey = (id: string) => `lfc:predvote:${id}`;

/** Current prediction tallies and this user's vote. */
async function getPrediction(eventId: string, kickoff: string, userId?: string): Promise<Prediction> {
  const [counts, myVote] = await Promise.all([
    redis.hGetAll(predCountKey(eventId)),
    userId ? redis.hGet(predVoteKey(eventId), userId) : Promise.resolve(undefined),
  ]);
  return {
    home: Number(counts.home ?? 0),
    draw: Number(counts.draw ?? 0),
    away: Number(counts.away ?? 0),
    myVote: (myVote as PredictionChoice | undefined) ?? null,
    locked: Date.now() > Date.parse(kickoff) - PREDICTION_LOCK,
  };
}

/** Full match centre for one fixture, personalised for the viewer. */
export async function getMatchCenter(
  eventId: string,
  leagueSlug: string,
  user: { id?: string | undefined; name?: string | undefined }
): Promise<MatchCenterResponse> {
  const [shared, config] = await Promise.all([getSharedCenter(eventId, leagueSlug), getConfig()]);
  const { kickoff, state } = shared.card;
  const features = {
    ratings: config.communityRatings,
    predictor: config.scorePredictor,
    table: config.leagueTable,
  };
  const [card, prediction, reminded, table, ratings, pick, league] = await Promise.all([
    withThreads(shared.card),
    getPrediction(eventId, kickoff, user.id),
    user.name ? redis.hGet(remindKey(eventId), user.name).then(Boolean) : Promise.resolve(false),
    // Cup ties have no table of their own: show the Premier League instead.
    features.table && !shared.table ? getPremierLeagueTable().catch(() => null) : Promise.resolve(shared.table),
    features.ratings ? getRatings(eventId, shared.lineups, state, kickoff, user.id) : Promise.resolve(null),
    features.predictor ? getPick(eventId, user.id) : Promise.resolve(null),
    features.predictor ? getLeague(kickoff, user.id) : Promise.resolve(null),
  ]);
  return {
    ...shared,
    card,
    table: features.table ? table : null,
    features,
    ratings,
    pick,
    league,
    prediction,
    reminded,
    loggedIn: Boolean(user.id),
  };
}

/** Records one vote per user; rejected once locked. */
export async function vote(
  eventId: string,
  kickoff: string,
  userId: string,
  choice: PredictionChoice
): Promise<Prediction> {
  if (Date.now() > Date.parse(kickoff) - PREDICTION_LOCK) {
    return getPrediction(eventId, kickoff, userId);
  }
  // hSetNX makes the first vote stick even if the user double-taps.
  const first = await redis.hSetNX(predVoteKey(eventId), userId, choice);
  if (first) await redis.hIncrBy(predCountKey(eventId), choice, 1);
  return getPrediction(eventId, kickoff, userId);
}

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
