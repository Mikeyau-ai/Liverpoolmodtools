/**
 * Pure parsers that turn ESPN schedule/summary payloads into the scoreboard
 * and match-centre shapes the web view renders. No Devvit imports (testable).
 */
import type {
  FeedItem,
  FormGame,
  HeadToHeadGame,
  LeagueTable,
  Lineup,
  LineupPlayer,
  MatchCard,
  StatRow,
  TeamLite,
} from '../../shared/api.ts';
import { isLiverpool, LFC_RED, opponentColor } from '../../shared/teams.ts';
import { isAbandoned, teamName } from './espn.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

/** Score is an object in the schedule feed but a string in summaries. */
function scoreOf(c: Loose): string {
  const s = c?.score;
  if (s == null) return '';
  return typeof s === 'object' ? String(s.displayValue ?? '') : String(s);
}

/** A kit as ESPN describes it: type is home, away, third or fourth. */
type Kit = { type?: string; color?: string; alternateColor?: string };

/** Kits worn in this match by team id. ESPN only adds them around kick-off, so this can be empty. */
function kitsWorn(d: Loose): Record<string, Kit> {
  return Object.fromEntries((d.rosters ?? []).map((r: Loose) => [String(r.team?.id), r.uniform ?? {}]));
}

/**
 * Builds both teams from ESPN competitors, coloured by the kits worn when known. Until then
 * Liverpool is red. If the two colours clash, the opponent gets its next colour.
 */
function teamsOf(cs: Loose[], kits: Record<string, Kit> = {}): { home: TeamLite; away: TeamLite } {
  const home = teamOf(cs.find((c) => c.homeAway === 'home'));
  const away = teamOf(cs.find((c) => c.homeAway === 'away'));
  const lfc = isLiverpool(home.id) ? home : away;
  const opponent = lfc === home ? away : home;
  const lfcKit = kits[lfc.id];
  // ESPN's home kit is plain ff0000, so keep the club's own red for that one.
  lfc.color = lfcKit?.color && lfcKit.type !== 'home' ? lfcKit.color : LFC_RED;
  const kit = kits[opponent.id];
  const alternate = cs.find((c) => String(c.team?.id) === opponent.id)?.team?.alternateColor;
  opponent.color = opponentColor(lfc.color, [kit?.color, kit?.alternateColor, opponent.color, alternate]);
  return { home, away };
}

/** Builds a TeamLite from an ESPN competitor (teamsOf settles the final colour). */
function teamOf(c: Loose): TeamLite {
  const t = c?.team ?? {};
  const id = String(t.id ?? '');
  return {
    id,
    name: teamName(t) || '?',
    abbr: t.abbreviation ?? (t.displayName ?? '?').slice(0, 3).toUpperCase(),
    color: t.color ?? '6b7280',
    score: scoreOf(c),
    ...(c?.winner && { winner: true }),
  };
}

/** Status text for a card: live clock / FT, empty before kickoff (client shows time). */
function statusText(status: Loose): string {
  const type = status?.type ?? {};
  if (type.state === 'pre' && !isAbandoned(type.name ?? '')) return '';
  return type.shortDetail ?? type.detail ?? status?.displayClock ?? '';
}

/** One schedule-feed event → MatchCard. */
export function cardFromScheduleEvent(e: Loose): MatchCard {
  const comp = e.competitions?.[0] ?? {};
  const cs: Loose[] = comp.competitors ?? [];
  return {
    eventId: String(e.id),
    leagueSlug: e.league?.slug ?? 'all',
    competition: e.league?.shortName ?? e.league?.name ?? '',
    kickoff: new Date(e.date).toISOString(),
    state: comp.status?.type?.state ?? 'pre',
    statusDetail: statusText(comp.status),
    ...teamsOf(cs),
    threads: {},
  };
}

/** Summary payload → MatchCard (fresher than the schedule feed while live). */
export function cardFromSummary(eventId: string, leagueSlug: string, d: Loose): MatchCard {
  const header = d.header ?? {};
  const comp = header.competitions?.[0] ?? {};
  const cs: Loose[] = comp.competitors ?? [];
  return {
    eventId,
    leagueSlug: header.league?.slug ?? leagueSlug,
    competition: header.league?.abbreviation ?? header.league?.name ?? '',
    kickoff: new Date(comp.date).toISOString(),
    state: comp.status?.type?.state ?? 'pre',
    statusDetail: statusText(comp.status),
    ...teamsOf(cs, kitsWorn(d)),
    threads: {},
  };
}

/** Classifies an ESPN play type into the small set the UI styles. */
export function feedKind(typeText: string): string {
  const t = typeText.toLowerCase();
  if (t.includes('own goal')) return 'own-goal';
  if (t.includes('penalty') && (t.includes('scored') || t.includes('goal'))) return 'penalty';
  if (t.startsWith('goal')) return 'goal';
  if (t.includes('red card')) return 'red';
  if (t.includes('yellow card')) return 'yellow';
  if (t.includes('substitution')) return 'sub';
  if (t.includes('var')) return 'var';
  if (/kickoff|halftime|half begins|half ends|start 2nd|end regular|full time|extra time|shootout/.test(t))
    return 'marker';
  return 'other';
}

/** Readable text for a key event (some markers come with no text). */
function keyEventText(k: Loose): string {
  if (k.text) return k.text;
  const names = (k.participants ?? []).map((p: Loose) => p.athlete?.displayName).filter(Boolean);
  return [k.type?.text, names.join(', ')].filter(Boolean).join(' — ');
}

/** Name without the first name: "Alexis Mac Allister" → "Mac Allister"; single names stay as they are. */
const surname = (name: string): string => name.split(' ').slice(1).join(' ') || name;

/**
 * Key moments in one short line each: goals with the score, cards, subs and period markers.
 * Newest first, so late goals show in the small panel. Feed has the full descriptions.
 */
export function parseSummaryTab(d: Loose): FeedItem[] {
  const cs: Loose[] = d.header?.competitions?.[0]?.competitors ?? [];
  const sides = ['home', 'away'].map((side) => cs.find((c) => c.homeAway === side)?.team);
  const goals = [0, 0]; // running score: home, away

  /** "Isak (LIV) 1–2", "Gomez for Muñoz (LIV)", "Janelt (BRE)"; ESPN's own text if a name is missing. */
  const shortText = (k: Loose, kind: string): string => {
    const side = sides.findIndex((t) => t && String(t.id) === String(k.team?.id));
    const isGoal = kind === 'goal' || kind === 'penalty' || kind === 'own-goal';
    if (isGoal && side >= 0 && !k.shootout) goals[side]!++;
    const names = (k.participants ?? []).map((p: Loose) => p.athlete?.displayName).filter(Boolean).map(surname);
    if (kind === 'marker' || side < 0 || !names[0] || (kind === 'sub' && !names[1])) return keyEventText(k);
    const score = k.shootout ? '' : ` ${goals.join('–')}`;
    const abbr = (i: number) => sides[i]?.abbreviation ?? teamName(sides[i]);
    // ESPN credits an own goal to the team that benefits, so the scorer plays for the other one.
    if (kind === 'own-goal') return `${names[0]} (${abbr(1 - side)}, own goal)${score}`;
    const who = `${kind === 'sub' ? `${names[0]} for ${names[1]}` : names[0]} (${abbr(side)}${kind === 'penalty' ? ', pen' : ''})`;
    return isGoal ? who + score : who;
  };

  return (d.keyEvents ?? [])
    .map((k: Loose) => {
      const kind = feedKind(k.type?.text ?? '');
      return { minute: k.clock?.displayValue ?? '', text: shortText(k, kind), kind, team: teamName(k.team) };
    })
    .filter((f: FeedItem) => f.kind !== 'other')
    .reverse();
}

/** Full commentary feed, newest first. */
export function parseFeed(d: Loose): FeedItem[] {
  return (d.commentary ?? [])
    .map((c: Loose) => ({
      minute: c.time?.displayValue ?? '',
      text: c.text ?? '',
      kind: feedKind(c.play?.type?.text ?? ''),
      team: teamName(c.play?.team),
    }))
    .filter((f: FeedItem) => f.text)
    .reverse();
}

/** Which ESPN stats to show, in order, with friendlier labels. */
const STAT_ROWS: [string, string][] = [
  ['totalShots', 'Shots'],
  ['shotsOnTarget', 'Shots on target'],
  ['wonCorners', 'Corners'],
  ['totalPasses', 'Passes'],
  ['accuratePasses', 'Accurate passes'],
  ['foulsCommitted', 'Fouls'],
  ['yellowCards', 'Yellow cards'],
  ['redCards', 'Red cards'],
  ['offsides', 'Offsides'],
  ['saves', 'Saves'],
  ['totalTackles', 'Tackles'],
];

/** Stats table + possession split from the boxscore. Home team first. */
export function parseStats(
  d: Loose,
  homeId: string
): { stats: StatRow[]; possession: { home: number; away: number } | null } {
  const teams: Loose[] = d.boxscore?.teams ?? [];
  const home = teams.find((t) => String(t.team?.id) === homeId) ?? teams[0];
  const away = teams.find((t) => t !== home);
  if (!home || !away) return { stats: [], possession: null };
  const val = (t: Loose, name: string) =>
    (t.statistics ?? []).find((s: Loose) => s.name === name)?.displayValue as string | undefined;
  const stats = STAT_ROWS.flatMap(([name, label]) => {
    const h = val(home, name);
    const a = val(away, name);
    return h == null && a == null ? [] : [{ label, home: h ?? '-', away: a ?? '-' }];
  });
  const hp = Number(val(home, 'possessionPct'));
  const ap = Number(val(away, 'possessionPct'));
  const possession = hp > 0 || ap > 0 ? { home: hp, away: ap } : null;
  return { stats, possession };
}

/** ESPN's sub flags are `{ didSub: boolean }` objects (older data used plain booleans). */
const didSub = (v: unknown): boolean =>
  typeof v === 'object' && v !== null ? Boolean((v as { didSub?: unknown }).didSub) : Boolean(v);

/** Lineups ordered home then away; empty until ESPN publishes team news. */
export function parseLineups(d: Loose, homeId: string, colors: Record<string, string>): Lineup[] {
  const toPlayer = (p: Loose): LineupPlayer => ({
    jersey: String(p.jersey ?? ''),
    name: p.athlete?.shortName ?? p.athlete?.displayName ?? '',
    position: p.position?.abbreviation ?? '',
    place: Number(p.formationPlace ?? 0),
    subbedOut: didSub(p.subbedOut),
    subbedIn: didSub(p.subbedIn),
  });
  const rosters: Loose[] = (d.rosters ?? []).filter((r: Loose) => (r.roster ?? []).length);
  rosters.sort((a, b) => (String(a.team?.id) === homeId ? -1 : String(b.team?.id) === homeId ? 1 : 0));
  return rosters.map((r) => ({
    team: teamName(r.team),
    color: colors[String(r.team?.id)] ?? '6b7280',
    formation: r.formation ?? '',
    starters: r.roster
      .filter((p: Loose) => p.starter)
      .map(toPlayer)
      .sort((a: LineupPlayer, b: LineupPlayer) => a.place - b.place),
    subs: r.roster.filter((p: Loose) => !p.starter).map(toPlayer),
  }));
}

/** Last five results per team (as ESPN lists them, most recent first). */
export function parseForm(d: Loose): { team: string; games: FormGame[] }[] {
  // Liverpool's form always comes first, whether they're home or away.
  const teams: Loose[] = [...(d.lastFiveGames ?? [])].sort(
    (a: Loose, b: Loose) =>
      Number(isLiverpool(String(b.team?.id))) - Number(isLiverpool(String(a.team?.id)))
  );
  return teams.map((t: Loose) => ({
    team: teamName(t.team),
    games: [...(t.events ?? [])]
      .sort((a: Loose, b: Loose) => String(b.gameDate).localeCompare(String(a.gameDate)))
      .map((e: Loose) => ({
        date: e.gameDate ?? '',
        atVs: e.atVs ?? '',
        opponent: e.opponent?.displayName ?? '',
        opponentId: String(e.opponent?.id ?? ''),
        score: e.score ?? '',
        result: e.gameResult ?? '',
        competition: e.leagueAbbreviation ?? e.leagueName ?? '',
      })),
  }));
}

/** Last meetings between the two sides from ESPN's head-to-head series, newest first. */
export function parseHeadToHead(d: Loose): HeadToHeadGame[] {
  const series = (d.seasonseries ?? []).find((s: Loose) => s.type === 'head-to-head');
  /** One side of a meeting. */
  const side = (e: Loose, ha: string) => {
    const c = (e.competitors ?? []).find((x: Loose) => x.homeAway === ha) ?? {};
    return { id: String(c.team?.id ?? ''), name: teamName(c.team) || '?', score: String(c.score ?? '') };
  };
  return [...(series?.events ?? [])]
    .filter((e: Loose) => e.statusType?.completed)
    .sort((a: Loose, b: Loose) => String(b.date).localeCompare(String(a.date)))
    .slice(0, 5)
    .map((e: Loose) => ({
      date: e.date ?? '',
      // "2025-26 English Premier League" → "Premier League"
      competition: String(e.competitionName ?? '').replace(/^\d{4}(-\d{2,4})?\s+/, '').replace(/^English /, ''),
      neutral: Boolean(e.neutralSite),
      home: side(e, 'home'),
      away: side(e, 'away'),
    }));
}

/** Reads a stat by name from an ESPN standings entry. */
const statOf = (entry: Loose, name: string): Loose =>
  (entry.stats ?? []).find((s: Loose) => s.name === name);

/**
 * League table from either a match summary (`standings.groups[0]`, team is a
 * string) or the standings endpoint (`children[0]`, team is an object).
 * Returns null when there's no table (cup ties).
 */
export function parseStandings(d: Loose): LeagueTable | null {
  const group = d.standings?.groups?.[0] ?? d.children?.[0];
  const entries: Loose[] = group?.standings?.entries ?? [];
  if (!entries.length) return null;
  const title = String(group.header ?? group.name ?? 'Table')
    .replace(/^\d{4}(-\d{2,4})?\s+/, '')
    .replace(/^English /, '')
    .replace(/ Standings$/, '');
  const rows = entries.map((e: Loose, i: number) => ({
    rank: Number(statOf(e, 'rank')?.value ?? i + 1),
    teamId: String(e.id ?? e.team?.id ?? ''),
    team: typeof e.team === 'string' ? e.team : (e.team?.displayName ?? '?'),
    played: Number(statOf(e, 'gamesPlayed')?.value ?? 0),
    won: Number(statOf(e, 'wins')?.value ?? 0),
    drawn: Number(statOf(e, 'ties')?.value ?? 0),
    lost: Number(statOf(e, 'losses')?.value ?? 0),
    gd: String(statOf(e, 'pointDifferential')?.displayValue ?? '0'),
    points: Number(statOf(e, 'points')?.value ?? 0),
  }));
  rows.sort((a, b) => a.rank - b.rank);
  return { title, rows };
}
