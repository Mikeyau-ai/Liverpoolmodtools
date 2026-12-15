/**
 * Post templates and placeholder rendering. Pure (no Devvit imports) so it can
 * be unit-tested with plain Node.
 */
import type { MatchDetails, TeamLineup } from './espn.ts';

/** The three thread types the app posts. */
export type ThreadKind = 'pre' | 'match' | 'post';

export const THREAD_KINDS: ThreadKind[] = ['pre', 'match', 'post'];

export const KIND_LABEL: Record<ThreadKind, string> = {
  pre: 'Pre-match',
  match: 'Match',
  post: 'Post-match',
};

/** Title/body template pair for one thread type. */
export type Template = { title: string; body: string };

/** Placeholders mods can use, shown as help text in the dashboard. */
export const PLACEHOLDER_HELP =
  '{home} {away} {opponent} {competition} {venue} {date_uk} {kickoff_uk} ' +
  '{home_score} {away_score} {score} {status} {goals} {red_cards} {lineups} ' +
  '{espn_link} {pre_thread} {match_thread}';

export const DEFAULT_TEMPLATES: Record<ThreadKind, Template> = {
  pre: {
    title: 'Pre-Match Thread: {home} vs {away} | {competition} | {kickoff_uk} UK',
    body: [
      '# {home} vs {away}',
      '',
      '**Competition:** {competition}  ',
      '**Venue:** {venue}  ',
      '**Kickoff:** {date_uk}, {kickoff_uk} UK time',
      '',
      'Use this thread for team news, predictions and build-up. The match thread will be posted before kickoff.',
      '',
      '[ESPN match page]({espn_link})',
    ].join('\n'),
  },
  match: {
    title: 'Match Thread: {home} vs {away} | {competition} | {kickoff_uk} UK',
    body: [
      '# {home} vs {away}',
      '',
      '**Competition:** {competition}  ',
      '**Venue:** {venue}  ',
      '**Kickoff:** {kickoff_uk} UK time',
      '',
      '## Lineups',
      '',
      '{lineups}',
      '',
      '[ESPN match page]({espn_link}) · [Pre-match thread]({pre_thread})',
    ].join('\n'),
  },
  post: {
    title: 'Post-Match Thread: {home} {home_score}-{away_score} {away} | {competition}',
    body: [
      '# {home} {home_score}-{away_score} {away}',
      '',
      '**Competition:** {competition}  ',
      '**Venue:** {venue}  ',
      '**Result:** {status}',
      '',
      '## Goals',
      '',
      '{goals}',
      '',
      '## Red cards',
      '',
      '{red_cards}',
      '',
      '[ESPN match page]({espn_link}) · [Match thread]({match_thread})',
    ].join('\n'),
  },
};

/** Extra values that come from the app's state rather than ESPN. */
export type RenderExtras = {
  preThreadUrl?: string | undefined;
  matchThreadUrl?: string | undefined;
};

/** Formats a date in UK time (handles GMT/BST automatically). */
function ukFormat(iso: string, opts: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    ...opts,
  }).format(new Date(iso));
}

/** Markdown list of key events, or a dash when there are none. */
function eventList(events: MatchDetails['goals']): string {
  if (events.length === 0) return '-';
  return events
    .map((e) => {
      // participants[0] is the scorer/player; [1] (if any) is the assister.
      const [who, assist] = e.players;
      const extra = assist && /goal/i.test(e.type) ? ` (assist: ${assist})` : '';
      const kind = /goal/i.test(e.type) && e.type !== 'Goal' ? ` — ${e.type}` : '';
      return `* ${e.minute} **${who ?? '?'}** (${e.team})${extra}${kind}`;
    })
    .join('\n');
}

/** Markdown table of starting XIs side by side, plus a subs line per team. */
function lineupBlock(lineups: TeamLineup[]): string {
  const [a, b] = lineups;
  if (!a || !b) return '_Lineups not yet announced._';
  const rows = Math.max(a.starters.length, b.starters.length);
  const cell = (p?: { jersey: string; name: string }) =>
    p ? `${p.jersey} ${p.name}` : '';
  const lines = [
    `| ${a.team} (${a.formation || '?'}) | ${b.team} (${b.formation || '?'}) |`,
    '|:--|:--|',
  ];
  for (let i = 0; i < rows; i++) {
    lines.push(`| ${cell(a.starters[i])} | ${cell(b.starters[i])} |`);
  }
  const subs = (t: TeamLineup) =>
    `**${t.team} subs:** ${t.subs.map((s) => s.name).join(', ') || '-'}`;
  return [lines.join('\n'), '', subs(a) + '  ', subs(b)].join('\n');
}

/** Builds the placeholder → value map for a match. */
export function placeholderValues(
  m: MatchDetails,
  extras: RenderExtras = {}
): Record<string, string> {
  const opponent = /liverpool/i.test(m.home) ? m.away : m.home;
  return {
    home: m.home,
    away: m.away,
    opponent,
    competition: m.competition,
    venue: m.venue || 'TBC',
    date_uk: ukFormat(m.kickoff, {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    }),
    kickoff_uk: ukFormat(m.kickoff, { hour: '2-digit', minute: '2-digit' }),
    home_score: m.homeScore || '0',
    away_score: m.awayScore || '0',
    score: `${m.homeScore || '0'}-${m.awayScore || '0'}`,
    status: m.statusDetail || m.statusName,
    goals: eventList(m.goals),
    red_cards: eventList(m.redCards),
    lineups: lineupBlock(m.lineups),
    espn_link: `https://www.espn.com/soccer/match/_/gameId/${m.eventId}`,
    pre_thread: extras.preThreadUrl ?? '',
    match_thread: extras.matchThreadUrl ?? '',
  };
}

/**
 * Replaces `{name}` placeholders. Unknown placeholders are left as-is so a
 * typo is visible in the post rather than silently blank.
 */
export function render(template: string, values: Record<string, string>): string {
  return template.replace(/\{([a-z_]+)\}/g, (whole, key: string) =>
    key in values ? (values[key] as string) : whole
  );
}

/**
 * Drops markdown links whose URL ended up empty (e.g. no pre-match thread was
 * posted), keeping the rest of the line tidy.
 */
export function stripEmptyLinks(text: string): string {
  return text
    .replace(/ ?· ?\[[^\]]*\]\(\)/g, '')
    .replace(/\[[^\]]*\]\(\) ?· ?/g, '')
    .replace(/\[[^\]]*\]\(\)/g, '');
}

/** Renders a full title/body for one thread. Titles are capped at Reddit's 300 chars. */
export function renderThread(
  tpl: Template,
  m: MatchDetails,
  extras: RenderExtras = {}
): Template {
  const values = placeholderValues(m, extras);
  return {
    title: render(tpl.title, values).slice(0, 300),
    body: stripEmptyLinks(render(tpl.body, values)),
  };
}
