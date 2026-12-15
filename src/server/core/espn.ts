/**
 * ESPN public soccer endpoints (unofficial, no key). Only `site.api.espn.com`
 * is used, matching the http allow-list in devvit.json.
 */

/** ESPN team id for Liverpool FC (men). */
export const LIVERPOOL_TEAM_ID = '364';

/** Which Liverpool side a fixture belongs to. */
export type Team = 'men' | 'women';

/** ESPN team ids per side (women play in `eng.w.1` and the women's cups). */
export const TEAM_IDS: Record<Team, string> = { men: LIVERPOOL_TEAM_ID, women: '19971' };

/**
 * ESPN calls both sides plain "Liverpool"; the women's side is renamed so
 * thread titles, goal comments and lineups never look like a men's match.
 */
const teamName = (t: { id?: unknown; displayName?: string } | undefined) =>
  String(t?.id) === TEAM_IDS.women ? 'Liverpool Women' : (t?.displayName ?? '');

export const BASE = 'https://site.api.espn.com/apis/site/v2/sports/soccer';

/** A Liverpool fixture as found in the team schedule feed. */
export type Fixture = {
  eventId: string;
  /** Men's or women's side. Missing on fixtures saved before women's support (= men). */
  team?: Team;
  /** ESPN league slug, e.g. `eng.1`, `uefa.champions`, `eng.league_cup`. */
  leagueSlug: string;
  competition: string;
  /** Kickoff as an ISO string (UTC). */
  kickoff: string;
  home: string;
  away: string;
  venue: string;
  statusName: string;
};

/** A single goal or red card pulled from the match summary. */
export type KeyEvent = {
  minute: string;
  type: string;
  team: string;
  players: string[];
};

/** One side's lineup from the match summary. */
export type TeamLineup = {
  team: string;
  formation: string;
  starters: { jersey: string; name: string; position: string }[];
  subs: { jersey: string; name: string }[];
};

/** Everything the post templates need about one match. */
export type MatchDetails = Fixture & {
  homeScore: string;
  awayScore: string;
  /** ESPN status state: `pre`, `in` or `post`. */
  state: string;
  completed: boolean;
  statusDetail: string;
  goals: KeyEvent[];
  redCards: KeyEvent[];
  lineups: TeamLineup[];
};

/** Fetches JSON from ESPN, throwing on non-2xx so callers can retry later. */
export async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`ESPN ${res.status} for ${url}`);
  return res.json();
}

// ESPN payloads are large and loosely shaped; we read them through this
// minimal "any-ish" type rather than modelling the whole schema.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

/** ESPN's league name without its country prefix: "English Carabao Cup" → "Carabao Cup". */
const competitionName = (name: string | undefined) => (name ?? '').replace(/^English /, '');

/**
 * Converts one event from the team schedule feed into a Fixture.
 * Exported for unit tests.
 */
export function parseScheduleEvent(e: Loose, team: Team = 'men'): Fixture {
  const comp = e.competitions?.[0] ?? {};
  const competitors: Loose[] = comp.competitors ?? [];
  const side = (ha: string) =>
    teamName(competitors.find((c) => c.homeAway === ha)?.team) || '?';
  return {
    eventId: String(e.id),
    team,
    leagueSlug: e.league?.slug ?? comp.league?.slug ?? 'all',
    competition: competitionName(e.league?.name),
    kickoff: new Date(e.date).toISOString(),
    home: side('home'),
    away: side('away'),
    venue: comp.venue?.fullName ?? '',
    statusName: comp.status?.type?.name ?? '',
  };
}

/**
 * Upcoming fixtures for one Liverpool side across every competition.
 * `fixture=true` is required — without it the feed only returns past results.
 */
export async function getUpcomingFixtures(team: Team = 'men'): Promise<Fixture[]> {
  const data = (await getJson(
    `${BASE}/all/teams/${TEAM_IDS[team]}/schedule?fixture=true`
  )) as Loose;
  const events: Loose[] = data.events ?? [];
  return events
    .map((e) => parseScheduleEvent(e, team))
    .sort((a, b) => a.kickoff.localeCompare(b.kickoff));
}

/** Pulls goals/red cards/lineups out of a summary payload. Exported for tests. */
export function parseSummary(eventId: string, leagueSlug: string, d: Loose): MatchDetails {
  const header = d.header ?? {};
  const comp = header.competitions?.[0] ?? {};
  const competitors: Loose[] = comp.competitors ?? [];
  const side = (ha: string) => competitors.find((c) => c.homeAway === ha);
  const status = comp.status?.type ?? {};

  // keyEvents mixes goals, cards, subs, kickoff markers — keep goals and reds.
  const keyEvents: Loose[] = d.keyEvents ?? [];
  const toKeyEvent = (k: Loose): KeyEvent => ({
    minute: k.clock?.displayValue ?? '',
    type: k.type?.text ?? '',
    team: teamName(k.team),
    players: (k.participants ?? []).map(
      (p: Loose) => p.athlete?.displayName ?? ''
    ),
  });
  const goals = keyEvents.filter((k) => k.scoringPlay).map(toKeyEvent);
  const redCards = keyEvents
    .filter((k) => /red card/i.test(k.type?.text ?? ''))
    .map(toKeyEvent);

  // Rosters are empty until ESPN publishes team news (~1h before kickoff).
  const lineups: TeamLineup[] = (d.rosters ?? [])
    .filter((r: Loose) => (r.roster ?? []).length > 0)
    .map((r: Loose) => ({
      team: teamName(r.team),
      formation: r.formation ?? '',
      starters: r.roster
        .filter((p: Loose) => p.starter)
        .map((p: Loose) => ({
          jersey: String(p.jersey ?? ''),
          name: p.athlete?.displayName ?? '',
          position: p.position?.abbreviation ?? '',
        })),
      subs: r.roster
        .filter((p: Loose) => !p.starter)
        .map((p: Loose) => ({
          jersey: String(p.jersey ?? ''),
          name: p.athlete?.displayName ?? '',
        })),
    }));

  return {
    eventId,
    leagueSlug: header.league?.slug ?? leagueSlug,
    competition: competitionName(header.league?.name),
    kickoff: new Date(comp.date).toISOString(),
    home: teamName(side('home')?.team) || '?',
    away: teamName(side('away')?.team) || '?',
    venue: d.gameInfo?.venue?.fullName ?? '',
    statusName: status.name ?? '',
    homeScore: String(side('home')?.score ?? ''),
    awayScore: String(side('away')?.score ?? ''),
    state: status.state ?? '',
    completed: Boolean(status.completed),
    statusDetail: status.detail ?? '',
    goals,
    redCards,
    lineups,
  };
}

/** Full match details (score, events, lineups) for one event. */
export async function getMatchDetails(
  eventId: string,
  leagueSlug: string
): Promise<MatchDetails> {
  const d = await getJson(
    `${BASE}/${leagueSlug}/summary?event=${encodeURIComponent(eventId)}`
  );
  return parseSummary(eventId, leagueSlug, d);
}

/** True when ESPN says the match will not finish normally (postponed etc.). */
export function isAbandoned(statusName: string): boolean {
  return /POSTPONED|CANCELED|CANCELLED|ABANDONED/.test(
    statusName
  );
}
