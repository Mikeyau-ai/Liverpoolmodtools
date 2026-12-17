/** Spots the moments worth animating by comparing one match-centre refresh with the next. */
import type { MatchCenterResponse } from './api.ts';
import { isLiverpool } from './teams.ts';

/** Something that just happened, with what its animation needs to show. */
export type Moment =
  | { type: 'kickoff'; sideways: boolean }
  /** `name` is the scorer, or the team if ESPN hasn't named one yet. `color` is the scorers' kit (hex, no '#'). */
  | { type: 'goal'; lfc: boolean; name: string; score: string; color: string }
  /** `crests` are team ids: the winner's, or both for a draw. */
  | { type: 'fulltime'; lfc: boolean; title: string; score: string; crests: string[] };

type Snapshot = Pick<MatchCenterResponse, 'card' | 'summary' | 'features' | 'kickoffSideways'>;

/** The result, as the full-time animation shows it. */
function fullTime({ home, away }: Snapshot['card'], score: string): Moment {
  const lead = Number(home.score) - Number(away.score);
  // Level but with a winner means penalties.
  const winner = lead > 0 ? home : lead < 0 ? away : [home, away].find((t) => t.winner);
  if (!winner) return { type: 'fulltime', lfc: false, title: 'Draw', score, crests: [home.id, away.id] };
  const lfc = isLiverpool(winner.id);
  const pens = lead === 0 ? ' on pens' : '';
  const title = lfc ? `LIVERPOOL WIN${pens.toUpperCase()}!` : `${winner.name} win${pens}`;
  return { type: 'fulltime', lfc, title, score, crests: [winner.id] };
}

/** What happened between two refreshes, or null if nothing did (or the mods have switched that animation off). */
export function momentBetween(before: Snapshot, after: Snapshot): Moment | null {
  const { card, features } = after;
  const [was, now] = [before.card.state, card.state];
  const score = `${card.home.score || 0} – ${card.away.score || 0}`;

  if (was === 'pre' && now === 'in') {
    return features.startEndAnimations ? { type: 'kickoff', sideways: before.kickoffSideways } : null;
  }
  if (was === 'in' && now === 'post' && features.startEndAnimations) {
    // ESPN also ends abandoned and postponed matches this way.
    return /abandon|postpon|cancel|suspend/i.test(card.statusDetail) ? null : fullTime(card, score);
  }
  if (was !== 'in' || !features.goalAnimations) return null;

  const scored = (['home', 'away'] as const).filter((s) => Number(card[s].score) > Number(before.card[s].score));
  // Both in one refresh is very rare; show Liverpool's.
  const team = scored.map((s) => card[s]).sort((a, b) => Number(isLiverpool(b.id)) - Number(isLiverpool(a.id)))[0];
  if (!team) return null;
  const lfc = isLiverpool(team.id);
  // Summary goals read "Isak (LIV) 1–2". The score can arrive before the scorer does, so check it's this goal.
  const tally = ` ${card.home.score || 0}–${card.away.score || 0}`;
  const goal = after.summary.find((i) => ['goal', 'penalty', 'own-goal'].includes(i.kind));
  const scorer = goal?.text.endsWith(tally) ? goal.text.slice(0, -tally.length) : team.name;
  const name = lfc ? scorer.replace(` (${team.abbr})`, '') : scorer;
  return { type: 'goal', lfc, name, score, color: team.color };
}
