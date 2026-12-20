/**
 * Data behind the interactive scoreboard / match centre: cached ESPN reads,
 * thread links, and the viewer's fan features (fan.ts).
 */
import { cache, redis } from '@devvit/web/server';
import type {
  MatchCard,
  MatchCenterResponse,
  ScoreboardResponse,
} from '../../shared/api.ts';
import { LIVERPOOL_IDS } from '../../shared/teams.ts';
import { BASE, getJson } from './espn.ts';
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
import { getLeague, getPick, getPrediction, getRatings, isReminded } from './fan.ts';
import { getState } from './lifecycle.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

/** Competitions whose result lists we merge for "recent results" (ESPN has no all-comps results feed). */
const RESULT_LEAGUES = ['eng.1', 'uefa.champions', 'uefa.europa', 'eng.fa', 'eng.league_cup', 'eng.charity'];

/** Seconds to cache match-centre data, shared by all viewers. 5 is the lowest Devvit allows. */
const LIVE_TTL = 5;
/** Seconds to cache fixture/result lists. */
const LIST_TTL = 300;

/** Match-centre fields that are the same for every viewer (safe to share-cache). */
type SharedCenter = Omit<
  MatchCenterResponse,
  'prediction' | 'reminded' | 'loggedIn' | 'features' | 'kickoffSideways' | 'ratings' | 'pick' | 'league'
>;

/** Seconds to cache the fallback league table. */
const TABLE_TTL = 3600;

/** Premier League or WSL table, used for cup ties (their summaries carry no table). */
async function getLeagueTable(slug: 'eng.1' | 'eng.w.1') {
  return cache(
    async () => parseStandings(await getJson(`https://site.api.espn.com/apis/v2/sports/soccer/${slug}/standings`)),
    { key: `lfc:sb:table:${slug}`, ttl: TABLE_TTL }
  );
}

/** Upcoming fixtures (all competitions) as cards, cached. */
async function getUpcomingCards(): Promise<MatchCard[]> {
  return cache(
    async () => {
      const d = (await getJson(
        `${BASE}/all/teams/${LIVERPOOL_IDS.men}/schedule?fixture=true`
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
          getJson(`${BASE}/${slug}/teams/${LIVERPOOL_IDS.men}/schedule`)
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

/** Raw summary → everything in the match centre except per-user fields, cached ~5s. */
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

/**
 * Which way this match's countdown spins at kick-off: the opposite way to the last match.
 * Only settled in the last minutes before kick-off, so opening a far-off fixture doesn't use up a turn.
 * Viewers arriving together all work out the same answer, so it doesn't matter who saves it first.
 */
async function kickoffSideways(card: MatchCard): Promise<boolean> {
  if (card.state !== 'pre' || Date.parse(card.kickoff) - Date.now() > 10 * 60_000) return false;
  const key = 'lfc:kickoff-spin';
  const last = JSON.parse((await redis.get(key)) ?? 'null') as { eventId: string; sideways: boolean } | null;
  if (last?.eventId === card.eventId) return last.sideways;
  const sideways = last ? !last.sideways : false;
  await redis.set(key, JSON.stringify({ eventId: card.eventId, sideways }));
  return sideways;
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

/** Full match centre for one fixture, personalised for the viewer. */
export async function getMatchCenter(
  eventId: string,
  leagueSlug: string,
  user: { id?: string | undefined; name?: string | undefined }
): Promise<MatchCenterResponse> {
  const [shared, config] = await Promise.all([getSharedCenter(eventId, leagueSlug), getConfig()]);
  const { kickoff, state, home, away } = shared.card;
  const women = [home.id, away.id].includes(LIVERPOOL_IDS.women);
  const features = {
    ratings: config.communityRatings,
    predictor: config.scorePredictor,
    table: config.leagueTable,
    goalAnimations: config.goalAnimations,
    startEndAnimations: config.startEndAnimations,
  };
  const [card, prediction, reminded, table, ratings, pick, league, sideways] = await Promise.all([
    withThreads(shared.card),
    getPrediction(eventId, kickoff, user.id),
    user.name ? isReminded(eventId, user.name) : Promise.resolve(false),
    // Cup ties have no table of their own: show the side's league instead.
    features.table && !shared.table ? getLeagueTable(women ? 'eng.w.1' : 'eng.1').catch(() => null) : Promise.resolve(shared.table),
    features.ratings ? getRatings(eventId, shared.lineups, state, kickoff, user.id) : Promise.resolve(null),
    features.predictor ? getPick(eventId, user.id) : Promise.resolve(null),
    features.predictor ? getLeague(kickoff, user.id) : Promise.resolve(null),
    features.startEndAnimations ? kickoffSideways(shared.card) : Promise.resolve(false),
  ]);
  return {
    ...shared,
    card,
    table: features.table ? table : null,
    features,
    kickoffSideways: sideways,
    ratings,
    pick,
    league,
    prediction,
    reminded,
    loggedIn: Boolean(user.id),
  };
}
