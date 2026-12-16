/** Unit tests for the pure parts: ESPN parsing, template rendering, job timing. */
/* eslint-disable @typescript-eslint/no-floating-promises -- node:test registers tests; the returned promise is not needed */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAbandoned, parseScheduleEvent, parseSummary, type MatchDetails } from './espn.ts';
import { DEFAULT_TEMPLATES, render, renderThread, stripEmptyLinks } from './templates.ts';
import { HOUR, MIN, plannedTimes, ukDayBeforeAt } from './timing.ts';

/** Minimal match used by the template tests. */
const match: MatchDetails = {
  eventId: '401921842',
  leagueSlug: 'eng.league_cup',
  competition: 'English Carabao Cup',
  kickoff: '2026-10-28T20:00:00.000Z',
  home: 'Liverpool',
  away: 'Chelsea',
  venue: 'Anfield',
  statusName: 'STATUS_FULL_TIME',
  homeScore: '2',
  awayScore: '1',
  state: 'post',
  completed: true,
  statusDetail: 'FT',
  goals: [{ minute: "21'", type: 'Goal', team: 'Liverpool', players: ['Alexander Isak', 'Mohamed Salah'] }],
  redCards: [],
  lineups: [],
};

const config = {
  preMatchTiming: 'hours' as const,
  preMatchHoursBefore: 24,
  preMatchDayBeforeHour: 7,
  matchMinutesBefore: 60,
  postMatchPollStartMinutes: 105,
};

test('render replaces known placeholders and keeps unknown ones visible', () => {
  assert.equal(render('{home} v {away} {typo}', { home: 'A', away: 'B' }), 'A v B {typo}');
});

test('kickoff is shown in UK time (GMT in late October)', () => {
  const { title } = renderThread(DEFAULT_TEMPLATES.pre, match);
  assert.match(title, /Liverpool vs Chelsea \| English Carabao Cup \| 20:00 UK/);
});

test('kickoff respects BST in summer', () => {
  const { title } = renderThread(DEFAULT_TEMPLATES.pre, { ...match, kickoff: '2026-08-23T15:30:00.000Z' });
  assert.match(title, /16:30 UK/);
});

test('post-match body lists goals with assists and drops empty thread links', () => {
  const { title, body } = renderThread(DEFAULT_TEMPLATES.post, match);
  assert.equal(title, 'Post-Match Thread: Liverpool 2-1 Chelsea | English Carabao Cup');
  assert.match(body, /\* 21' \*\*Alexander Isak\*\* \(Liverpool\) \(assist: Mohamed Salah\)/);
  assert.doesNotMatch(body, /\]\(\)/);
  assert.match(body, /\[ESPN match page\]\(https:\/\/www\.espn\.com\/soccer\/match\/_\/gameId\/401921842\)$/m);
});

test('stripEmptyLinks keeps filled links', () => {
  assert.equal(stripEmptyLinks('[a](x) · [b]()'), '[a](x)');
  assert.equal(stripEmptyLinks('[a]() · [b](y)'), '[b](y)');
});

test('match thread shows a placeholder when lineups are not out', () => {
  assert.match(renderThread(DEFAULT_TEMPLATES.match, match).body, /Lineups not yet announced/);
});

test('plannedTimes: normal day schedules at configured offsets', () => {
  const kickoff = Date.parse(match.kickoff);
  const t = plannedTimes(match.kickoff, config, kickoff - 48 * HOUR);
  assert.equal(t.pre?.getTime(), kickoff - 24 * HOUR);
  assert.equal(t.match?.getTime(), kickoff - 60 * MIN);
  assert.equal(t.poll?.getTime(), kickoff + 105 * MIN);
});

test('plannedTimes: late install runs overdue slots in a minute, skips useless ones', () => {
  const kickoff = Date.parse(match.kickoff);
  const now = kickoff + 30 * MIN; // match already started
  const t = plannedTimes(match.kickoff, config, now);
  assert.equal(t.pre, null); // pre-match pointless after kickoff
  assert.equal(t.match?.getTime(), now + MIN); // still useful during the game
  assert.equal(t.poll?.getTime(), kickoff + 105 * MIN);
});

test('ukDayBeforeAt: 7am UK the day before, in GMT and BST', () => {
  // Winter (GMT): Sat 31 Oct 2026 07:00 UK = 07:00Z.
  assert.equal(new Date(ukDayBeforeAt(Date.parse('2026-11-01T14:00Z'), 7)).toISOString(), '2026-10-31T07:00:00.000Z');
  // Summer (BST): 7am UK = 06:00Z.
  assert.equal(new Date(ukDayBeforeAt(Date.parse('2026-08-23T15:30Z'), 7)).toISOString(), '2026-08-22T06:00:00.000Z');
  // Kickoff 23:30Z on a BST night is already the next UK day, so "day before" is that UK day minus one.
  assert.equal(new Date(ukDayBeforeAt(Date.parse('2026-08-22T23:30Z'), 7)).toISOString(), '2026-08-22T06:00:00.000Z');
});

test('plannedTimes: day-before timing uses the fixed UK time', () => {
  const kickoff = Date.parse(match.kickoff); // Wed 28 Oct 2026 20:00 UK (GMT)
  const t = plannedTimes(match.kickoff, { ...config, preMatchTiming: 'dayBefore' }, kickoff - 72 * HOUR);
  assert.equal(t.pre?.toISOString(), '2026-10-27T07:00:00.000Z');
});

test("women's fixtures are labelled Liverpool Women", () => {
  const f = parseScheduleEvent(
    {
      id: 1,
      date: '2026-11-08T12:00Z',
      league: { slug: 'eng.w.1', name: "English Women's Super League" },
      competitions: [
        {
          competitors: [
            { homeAway: 'home', team: { id: '19971', displayName: 'Liverpool' } },
            { homeAway: 'away', team: { id: '19973', displayName: 'Arsenal' } },
          ],
        },
      ],
    },
    'women'
  );
  assert.equal(f.team, 'women');
  assert.equal(f.home, 'Liverpool Women');
  assert.equal(f.away, 'Arsenal');
  assert.equal(f.competition, "Women's Super League");
});

test('parseScheduleEvent reads teams, league and kickoff', () => {
  const f = parseScheduleEvent({
    id: 401921842,
    date: '2026-10-28T20:00Z',
    league: { slug: 'eng.league_cup', name: 'English Carabao Cup' },
    competitions: [
      {
        venue: { fullName: 'Anfield' },
        status: { type: { name: 'STATUS_SCHEDULED' } },
        competitors: [
          { homeAway: 'away', team: { displayName: 'Chelsea' } },
          { homeAway: 'home', team: { displayName: 'Liverpool' } },
        ],
      },
    ],
  });
  assert.deepEqual(f, {
    eventId: '401921842',
    team: 'men',
    leagueSlug: 'eng.league_cup',
    competition: 'Carabao Cup',
    kickoff: '2026-10-28T20:00:00.000Z',
    home: 'Liverpool',
    away: 'Chelsea',
    venue: 'Anfield',
    statusName: 'STATUS_SCHEDULED',
  });
});

test('parseSummary keeps goals and red cards, ignores yellows', () => {
  const d = parseSummary('1', 'eng.1', {
    header: {
      league: { slug: 'eng.1', name: 'English Premier League' },
      competitions: [
        {
          date: '2026-10-11T15:30Z',
          status: { type: { name: 'STATUS_FINAL_PEN', state: 'post', completed: true, detail: 'FT-Pens' } },
          competitors: [
            { homeAway: 'home', score: '1', team: { displayName: 'Liverpool' } },
            { homeAway: 'away', score: '1', team: { displayName: 'Arsenal' } },
          ],
        },
      ],
    },
    keyEvents: [
      { scoringPlay: true, clock: { displayValue: "10'" }, type: { text: 'Goal' }, team: { displayName: 'Liverpool' }, participants: [{ athlete: { displayName: 'Salah' } }] },
      { clock: { displayValue: "20'" }, type: { text: 'Yellow Card' }, team: { displayName: 'Arsenal' } },
      { clock: { displayValue: "80'" }, type: { text: 'Red Card' }, team: { displayName: 'Arsenal' }, participants: [{ athlete: { displayName: 'Rice' } }] },
    ],
    rosters: [],
  });
  assert.equal(d.completed, true);
  assert.equal(d.goals.length, 1);
  assert.deepEqual(d.redCards.map((r) => r.players[0]), ['Rice']);
});

test('isAbandoned flags postponed but not delayed', () => {
  assert.equal(isAbandoned('STATUS_POSTPONED'), true);
  assert.equal(isAbandoned('STATUS_DELAYED'), false);
});

test('formationRows puts a detailed 4-2-3-1 in the right lines, and mirrors it', async () => {
  const { formationRows } = await import('../../shared/pitch.ts');
  // Real Liverpool 4-2-3-1 from ESPN: place 4 (LM) and 8 (RM) are the holding pair.
  const xi = [
    [1, 'G'], [2, 'RB'], [3, 'LB'], [4, 'LM'], [5, 'CD-R'], [6, 'CD-L'],
    [7, 'AM-R'], [8, 'RM'], [9, 'F'], [10, 'AM'], [11, 'AM-L'],
  ].map(([place, position]) => ({
    jersey: String(place), name: String(position), position: String(position), place: Number(place), subbedOut: false, subbedIn: false,
  }));
  const rows = formationRows('4-2-3-1', xi).map((r) => r.map((p) => p.position));
  assert.deepEqual(rows, [['G'], ['LB', 'CD-L', 'CD-R', 'RB'], ['LM', 'RM'], ['AM-L', 'AM', 'AM-R'], ['F']]);
  const mirrored = formationRows('4-2-3-1', xi, true).map((r) => r.map((p) => p.position));
  assert.deepEqual(mirrored[1], ['RB', 'CD-R', 'CD-L', 'LB']);
});

test('live parsers: feed kinds and form ordering', async () => {
  const { feedKind, parseForm } = await import('./live.ts');
  assert.equal(feedKind('Goal - Volley'), 'goal');
  assert.equal(feedKind('Own Goal'), 'own-goal');
  assert.equal(feedKind('Penalty - Scored'), 'penalty');
  assert.equal(feedKind('Substitution'), 'sub');
  assert.equal(feedKind('Halftime'), 'marker');
  const form = parseForm({ lastFiveGames: [{ team: { displayName: 'Liverpool' }, events: [
    { gameDate: '2026-09-01T00:00Z', opponent: { id: 1, displayName: 'A' }, gameResult: 'W' },
    { gameDate: '2026-10-01T00:00Z', opponent: { id: 2, displayName: 'B' }, gameResult: 'L' },
  ] }] });
  assert.deepEqual(form[0]!.games.map((g) => g.opponent), ['B', 'A']);
  assert.equal(form[0]!.games[0]!.opponentId, '2');
});

test('word filter: whole words, phrases, wildcards, case', async () => {
  const { compileMatcher, parseWordList } = await import('./wordfilter.ts');
  const list = parseWordList('Rat\nscam*, *spoiler* \n\nbuy  followers\nrat');
  assert.deepEqual(list, ['rat', 'scam*', '*spoiler*', 'buy  followers']);
  const hit = compileMatcher(list);
  assert.equal(hit('What a RAT!'), 'rat');
  assert.equal(hit('pirate ship'), null); // whole-word only
  assert.equal(hit('total scammers'), 'scam*');
  assert.equal(hit('no-spoilers please'), '*spoiler*');
  assert.equal(hit('nospoilerhere'), '*spoiler*');
  assert.equal(hit('buy\n followers now'), 'buy  followers');
  assert.equal(hit('Anfield is rocking'), null);
  assert.equal(compileMatcher(['ébano'])('ÉBANO!'), 'ébano'); // unicode + case
  assert.equal(compileMatcher(['c++'])('i love c++ code'), 'c++'); // regex chars escaped
});

test('live parsers: Liverpool form first when away; head-to-head', async () => {
  const { parseForm, parseHeadToHead } = await import('./live.ts');
  const form = parseForm({ lastFiveGames: [
    { team: { id: '363', displayName: 'Chelsea' }, events: [] },
    { team: { id: '364', displayName: 'Liverpool' }, events: [] },
  ] });
  assert.deepEqual(form.map((t) => t.team), ['Liverpool', 'Chelsea']);

  const meeting = (date: string, comp: string, home: string, hs: string, as: string) => ({
    date,
    competitionName: comp,
    statusType: { completed: true },
    competitors: [
      { homeAway: 'home', score: hs, team: { id: home === 'Liverpool' ? '364' : '363', displayName: home } },
      { homeAway: 'away', score: as, team: { id: home === 'Liverpool' ? '363' : '364', displayName: home === 'Liverpool' ? 'Chelsea' : 'Liverpool' } },
    ],
  });
  const h2h = parseHeadToHead({ seasonseries: [{ type: 'head-to-head', events: [
    meeting('2024-02-25T15:00Z', '2023-24 English Carabao Cup', 'Chelsea', '0', '1'),
    meeting('2026-05-09T11:30Z', '2025-26 English Premier League', 'Liverpool', '1', '1'),
  ] }] });
  assert.equal(h2h[0]!.competition, 'Premier League'); // newest first, season + "English" trimmed
  assert.equal(h2h[1]!.competition, 'Carabao Cup');
  assert.deepEqual(h2h[1]!.away, { id: '364', name: 'Liverpool', score: '1' });
  assert.deepEqual(parseHeadToHead({}), []);
});

test('ESPN sub flags are objects: {didSub:false} means not subbed', async () => {
  const { parseLineups } = await import('./live.ts');
  const player = (jersey: string, sub: unknown) => ({
    jersey, starter: false, athlete: { displayName: `P${jersey}` }, subbedIn: sub, subbedOut: { didSub: false },
  });
  const [lfc] = parseLineups(
    { rosters: [{ team: { id: '364', displayName: 'Liverpool' }, roster: [player('19', { didSub: false }), player('20', { didSub: true }), player('21', true)] }] },
    '364',
    {}
  );
  assert.deepEqual(lfc!.subs.map((p) => [p.jersey, p.subbedIn, p.subbedOut]), [
    ['19', false, false],
    ['20', true, false],
    ['21', true, false],
  ]);
});

test("women's matches: named, ordered and coloured as Liverpool in the match centre", async () => {
  const { cardFromSummary, parseForm, parseHeadToHead, parseLineups } = await import('./live.ts');
  const lfc = { id: '19971', displayName: 'Liverpool' };
  const other = { id: '21048', displayName: 'Burnley' };
  const card = cardFromSummary('1', 'eng.w.1', {
    header: {
      competitions: [
        {
          date: '2026-12-16T19:00Z',
          status: { type: { name: 'STATUS_ABANDONED', state: 'pre', shortDetail: 'Abandoned' } },
          competitors: [
            { homeAway: 'home', team: other },
            { homeAway: 'away', team: lfc },
          ],
        },
      ],
    },
  });
  assert.equal(card.away.name, 'Liverpool Women');
  assert.equal(card.away.color, 'c8102e');
  assert.equal(card.statusDetail, 'Abandoned');
  const form = parseForm({ lastFiveGames: [{ team: other, events: [] }, { team: lfc, events: [] }] });
  assert.deepEqual(form.map((t) => t.team), ['Liverpool Women', 'Burnley']);
  const lineups = parseLineups({ rosters: [{ team: lfc, roster: [{ starter: true }] }] }, '21048', {});
  assert.equal(lineups[0]!.team, 'Liverpool Women');
  const h2h = parseHeadToHead({
    seasonseries: [
      {
        type: 'head-to-head',
        events: [
          {
            statusType: { completed: true },
            competitors: [
              { homeAway: 'home', score: '2', team: lfc },
              { homeAway: 'away', score: '0', team: other },
            ],
          },
        ],
      },
    ],
  });
  assert.equal(h2h[0]!.home.name, 'Liverpool Women');
});

test('preview form totals read ESPN winner-first scores from the side\'s own result', async () => {
  const { formTotals } = await import('../../shared/preview.ts');
  const game = (score: string, result: string) => ({
    date: '', atVs: '@', opponent: '', opponentId: '', competition: '', score, result,
  });
  assert.deepEqual(formTotals([game('3-0', 'L'), game('2-1', 'W'), game('0-0', 'D'), game('3-0', 'W')]), {
    scored: 5,
    conceded: 4,
    cleanSheets: 2,
  });
  assert.equal(formTotals([]), null);
});

test('formationRows places players when ESPN only sends D / M / F', async () => {
  const { formationRows } = await import('../../shared/pitch.ts');
  /** Builds an XI from [place, name, position]. */
  const xi = (list: [number, string, string][]) =>
    list.map(([place, name, position]) => ({ jersey: '', name, position, place, subbedOut: false, subbedIn: false }));
  // Liverpool v Bournemouth, 16 Dec 2026, as ESPN sent it before kick-off.
  const lfc = xi([
    [1, 'Mamardashvili', 'G'], [6, 'Gomez', 'D'], [3, 'Tsimikas', 'D'], [2, 'Frimpong', 'D'], [5, 'Araujo', 'D'],
    [10, 'McConnell', 'M'], [8, 'Mac Allister', 'M'], [11, 'Ngumoha', 'M'], [4, 'Nyoni', 'M'], [7, 'Muñoz', 'M'], [9, 'Barcola', 'F'],
  ]);
  assert.deepEqual(formationRows('4-2-3-1', lfc).map((r) => r.map((p) => p.name)), [
    ['Mamardashvili'],
    ['Tsimikas', 'Gomez', 'Araujo', 'Frimpong'],
    ['Nyoni', 'Mac Allister'],
    ['Ngumoha', 'McConnell', 'Muñoz'],
    ['Barcola'],
  ]);
  // 3-4-2-1: the lone striker (place 9) is furthest forward, behind him the two CFs.
  const leeds = xi([
    [1, 'GK', 'G'], [5, 'b', 'CD'], [4, 'a', 'CD-L'], [6, 'c', 'CD-R'], [8, 'e', 'CM-L'], [7, 'f', 'CM-R'],
    [3, 'd', 'LM'], [2, 'g', 'RM'], [9, 'Striker', 'F'], [11, 'h', 'CF-L'], [10, 'i', 'CF-R'],
  ]);
  assert.deepEqual(formationRows('3-4-2-1', leeds).slice(3).map((r) => r.map((p) => p.name)), [['h', 'i'], ['Striker']]);
});

test('team colours follow the kits worn, and never clash', async () => {
  const { cardFromSummary } = await import('./live.ts');
  const { isLightColor } = await import('../../shared/teams.ts');
  type Kit = { type: string; color: string; alternateColor?: string };
  /** [Liverpool, opponent] colours for an opponent with these ESPN colours and, once known, kits. */
  const colors = (color: string, alternateColor: string, lfcKit?: Kit, kit?: Kit) => {
    const card = cardFromSummary('1', 'eng.1', {
      header: { competitions: [{ date: '2026-12-16T20:00Z', competitors: [
        { homeAway: 'home', team: { id: '9', displayName: 'Other', color, alternateColor } },
        { homeAway: 'away', team: { id: '364', displayName: 'Liverpool', color: 'd11317' } },
      ] }] },
      rosters: [{ team: { id: '9' }, uniform: kit }, { team: { id: '364' }, uniform: lfcKit }],
    });
    return [card.away.color, card.home.color];
  };
  const home = { type: 'home', color: 'ff0000' };
  // Before ESPN knows the kits: Liverpool red, red opponents change, claret and orange don't.
  assert.deepEqual(colors('f42727', 'B57EDC'), ['c8102e', 'B57EDC']);
  assert.deepEqual(colors('660e36', '000000'), ['c8102e', '660e36']);
  assert.deepEqual(colors('f28800', 'ffffff'), ['c8102e', 'f28800']);
  assert.deepEqual(colors('e20520', 'CC0000'), ['c8102e', '1f2937']);
  // Real kits from 2026-27: Forest's sky blue third kit, then Liverpool's third kit at Brentford.
  assert.deepEqual(colors('c8102e', '1B3624', home, { type: 'third', color: '68b4df' }), ['c8102e', '68b4df']);
  assert.deepEqual(
    colors('f42727', '0f1c3f', { type: 'third', color: '565252' }, { type: 'home', color: 'fa003a' }),
    ['565252', 'fa003a']
  );
  // At Bournemouth both kits were red in ESPN's data, so the hosts get their second colour.
  assert.deepEqual(
    colors('f42727', 'B57EDC', { type: 'away', color: 'aa0118' }, { type: 'home', color: 'ff0000', alternateColor: '000000' }),
    ['aa0118', '000000']
  );
  assert.equal(isLightColor('ffffff'), true);
  assert.equal(isLightColor('c8102e'), false);
});

test('the Summary tab: one short line per event, newest first', async () => {
  const { parseSummaryTab } = await import('./live.ts');
  /** A key event for team 1 (home, LIV) or 2 (away, BRE) involving these players. */
  const ev = (type: string, team: string, ...names: string[]) =>
    ({ type: { text: type }, text: 'ESPN text', team: { id: team }, participants: names.map((n) => ({ athlete: { displayName: n } })) });
  const items = parseSummaryTab({
    header: { competitions: [{ competitors: [
      { homeAway: 'away', team: { id: '2', abbreviation: 'BRE' } },
      { homeAway: 'home', team: { id: '1', abbreviation: 'LIV' } },
    ] }] },
    keyEvents: [
      { type: { text: 'Kickoff' }, text: 'First Half begins.' },
      ev('Start Delay', '1'),
      ev('Goal - Header', '1', 'Alexis Mac Allister', 'Florian Wirtz'),
      ev('Own Goal', '2', 'Joe Gomez'),
      ev('Yellow Card', '2', 'Rayan'),
      ev('Penalty - Scored', '2', 'Igor Thiago'),
      ev('Substitution', '1', 'Joe Gomez', 'Víctor Muñoz'),
      ev('Red Card', '2', 'Vitaly Janelt'),
      ev('Red Card', '2'),
    ],
  });
  assert.deepEqual(items.map((i) => i.text), [
    'ESPN text', // no player named: keep ESPN's sentence
    'Janelt (BRE)',
    'Gomez for Muñoz (LIV)',
    'Thiago (BRE, pen) 1–2',
    'Rayan (BRE)',
    'Gomez (LIV, own goal) 1–1',
    'Mac Allister (LIV) 1–0',
    'First Half begins.',
  ]);
});
