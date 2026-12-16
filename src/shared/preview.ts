/** Pre-match comparison numbers, worked out from each side's recent results. */
import type { FormGame } from './api.ts';

export type FormTotals = { scored: number; conceded: number; cleanSheets: number };

/**
 * Goals for / against and clean sheets over a side's recent games, or null if it has none.
 * ESPN writes every score winner-first ("3-0" for a 3-0 defeat), so the result decides
 * which number belongs to this side.
 */
export function formTotals(games: FormGame[]): FormTotals | null {
  const totals = { scored: 0, conceded: 0, cleanSheets: 0 };
  let counted = 0;
  for (const g of games) {
    const m = /^(\d+)\s*-\s*(\d+)/.exec(g.score);
    if (!m) continue;
    const high = Math.max(Number(m[1]), Number(m[2]));
    const low = Math.min(Number(m[1]), Number(m[2]));
    const [us, them] = g.result === 'L' ? [low, high] : [high, low];
    totals.scored += us;
    totals.conceded += them;
    if (them === 0) totals.cleanSheets++;
    counted++;
  }
  return counted ? totals : null;
}
