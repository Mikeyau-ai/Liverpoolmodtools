/**
 * Pure rules for the match-day fan features: predictor scoring, seasons,
 * Man of the Match, and the text the app writes into threads/comments.
 * No Devvit imports, so it can be unit-tested with plain Node.
 */
import type { KeyEvent, MatchDetails } from './espn.ts';

/** Predictor points: 3 for the exact score, 1 for the right result, else 0. */
export function pointsFor(pick: string, home: number, away: number): number {
  const m = /^(\d+)-(\d+)$/.exec(pick);
  if (!m) return 0;
  const [h, a] = [Number(m[1]), Number(m[2])];
  if (h === home && a === away) return 3;
  return Math.sign(h - a) === Math.sign(home - away) ? 1 : 0;
}

/** Validates a "home-away" score pick (0–9 each side). */
export const isValidPick = (pick: string) => /^\d-\d$/.test(pick);

/** Football season a date belongs to: July onwards counts as the new season ("2026-27"). */
export function seasonOf(iso: string): string {
  const d = new Date(iso);
  const start = d.getUTCMonth() >= 6 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/**
 * Community Man of the Match: highest average among players rated by at least
 * a third of voters (so one fan's 10 for a 5-minute sub can't win it).
 */
export function pickMotm(
  players: { jersey: string; sum: number; votes: number }[],
  voters: number
): string | null {
  const minVotes = Math.max(1, Math.ceil(voters / 3));
  let best: { jersey: string; avg: number } | null = null;
  for (const p of players) {
    if (p.votes < minVotes) continue;
    const avg = p.sum / p.votes;
    if (!best || avg > best.avg) best = { jersey: p.jersey, avg };
  }
  return best?.jersey ?? null;
}

/**
 * Stable identity for a goal/red card, so each one is only commented once. Uses the
 * scorer only: ESPN can add the assist a few minutes later.
 */
export const eventKey = (e: KeyEvent) => `${e.type}|${e.minute}|${e.players[0] ?? ''}`;

/** Live score block put at the top of a text match thread while the game is on. */
export function liveBlock(m: MatchDetails): string {
  const score = `${m.home} ${m.homeScore || 0}-${m.awayScore || 0} ${m.away}`;
  const head = m.completed ? `## FULL TIME: ${score}` : `## 🔴 LIVE: ${score} (${m.statusDetail || 'kick-off'})`;
  const line = (e: KeyEvent) => `${e.minute} ${e.players[0] ?? '?'} (${e.team})`;
  const goals = m.goals.length ? m.goals.map(line).join(' · ') : 'None yet';
  const lines = [head, '', `**Goals:** ${goals}`];
  if (m.redCards.length) lines.push(`  \n**Red cards:** ${m.redCards.map(line).join(' · ')}`);
  lines.push('', m.completed ? '_Final score._' : '_Updated automatically every 30 seconds. Refresh to see the latest._', '', '---', '');
  return lines.join('\n');
}

/** Comment text for a goal or red card, with the current score. */
export function eventComment(e: KeyEvent, m: MatchDetails): string {
  const who = e.players[0] ?? 'Unknown';
  const score = `${m.home} ${m.homeScore || 0}-${m.awayScore || 0} ${m.away}`;
  if (/red card/i.test(e.type)) return `🟥 **RED CARD** ${e.minute} ${who} (${e.team})\n\n${score}`;
  const own = /own goal/i.test(e.type) ? ' (own goal)' : /penalty/i.test(e.type) ? ' (penalty)' : '';
  return `⚽ **GOAL!** ${e.minute} ${who}${own} for ${e.team}\n\n${score}`;
}
