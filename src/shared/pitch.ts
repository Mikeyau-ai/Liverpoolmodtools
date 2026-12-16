import type { LineupPlayer } from './api.ts';

/**
 * Where each ESPN formationPlace stands, per formation: lines from defence to attack, each
 * left→right from the team's own view (place 1 is always the keeper). Worked out from 1,235
 * ESPN lineups, where the numbering is the same in practice every time. Needed because ESPN
 * sometimes sends only D / M / F as positions, which say nothing about left or right.
 */
const SLOTS: Record<string, number[][]> = {
  '4-2-3-1': [[3, 6, 5, 2], [4, 8], [11, 10, 7], [9]],
  '4-3-3': [[3, 6, 5, 2], [8, 4, 7], [11, 9, 10]],
  '4-4-2': [[3, 6, 5, 2], [11, 8, 4, 7], [9, 10]],
  '4-1-4-1': [[3, 6, 5, 2], [4], [11, 10, 8, 7], [9]],
  '4-4-1-1': [[3, 6, 5, 2], [11, 8, 4, 7], [10], [9]],
  '4-5-1': [[3, 6, 5, 2], [11, 8, 10, 4, 7], [9]],
  '4-3-2-1': [[3, 6, 5, 2], [7, 4, 8], [11, 10], [9]],
  '4-1-2-1-2': [[3, 6, 5, 2], [4], [11, 7], [8], [9, 10]],
  '4-1-3-2': [[3, 6, 5, 2], [4], [11, 8, 7], [10, 9]],
  '4-2-2-2': [[3, 6, 5, 2], [8, 4], [11, 7], [9, 10]],
  '3-4-2-1': [[4, 5, 6], [3, 8, 7, 2], [11, 10], [9]],
  '3-5-2': [[4, 5, 6], [3, 8, 11, 7, 2], [9, 10]],
  '3-4-3': [[4, 5, 6], [3, 8, 7, 2], [11, 9, 10]],
  '3-4-1-2': [[4, 5, 6], [3, 8, 7, 2], [9], [11, 10]],
  '3-1-4-2': [[6, 4, 5], [8], [3, 11, 7, 2], [10, 9]],
  '3-5-1-1': [[4, 5, 6], [3, 8, 11, 7, 2], [10], [9]],
  '5-4-1': [[3, 4, 5, 6, 2], [11, 10, 8, 7], [9]],
  '5-3-2': [[3, 4, 5, 6, 2], [11, 8, 7], [9, 10]],
};

/**
 * Pitch depth for an ESPN position code: 0 GK, 1 defence, 2 midfield,
 * 3 attacking midfield / wingers, 4 forwards. Only used for formations not in SLOTS.
 */
export function lineRank(pos: string): number {
  const p = pos.toUpperCase();
  if (p === 'G' || p === 'GK') return 0;
  if (/^(CD|CB|SW|LB|RB|LWB|RWB|WB|D)/.test(p)) return 1;
  if (/^(DM|CM|LM|RM|M)/.test(p)) return 2;
  if (/^(AM|LW|RW|W)/.test(p)) return 3;
  return 4; // F, CF, ST, LF, RF …
}

/**
 * Lane across the pitch, left→right: 0 wide left (LB, LM, LW), 1 inner left
 * (CD-L, AM-L), 2 centre, 3 inner right, 4 wide right (RB, RM, RW).
 */
export function side(pos: string): number {
  const p = pos.toUpperCase();
  if (/^L(?!$)/.test(p)) return 0;
  if (p.endsWith('-L')) return 1;
  if (p.endsWith('-R')) return 3;
  if (/^R(?!$)/.test(p)) return 4;
  return 2;
}

/**
 * Splits starters into formation lines for the pitch view: GK first, then one
 * row per number in the formation (e.g. 4-2-3-1 → 4,2,3,1). Each row is
 * ordered left→right from the team's own point of view; pass `mirror` for the
 * team attacking down the screen so its left appears on the viewer's right.
 * Known formations use SLOTS; anything else is worked out from the position codes.
 */
export function formationRows(
  formation: string,
  starters: LineupPlayer[],
  mirror = false
): LineupPlayer[][] {
  const byPlace = new Map(starters.map((p) => [p.place, p]));
  const slots = SLOTS[formation];
  // Only when all eleven places are there, so nobody is ever dropped from the pitch.
  if (slots && starters.length === 11 && Array.from({ length: 11 }, (_, i) => i + 1).every((n) => byPlace.has(n))) {
    return [[1], ...slots].map((line) => {
      const row = line.map((n) => byPlace.get(n)!);
      return mirror ? row.reverse() : row;
    });
  }
  const sorted = [...starters].sort(
    (a, b) => lineRank(a.position) - lineRank(b.position) || a.place - b.place
  );
  const sizes = formation.split('-').map(Number).filter((n) => n > 0);
  const total = sizes.reduce((a, b) => a + b, 0);
  if (sorted.length !== 11 || total !== 10) return [sorted];
  const rows: LineupPlayer[][] = [sorted.slice(0, 1)];
  let i = 1;
  for (const n of sizes) {
    rows.push(sorted.slice(i, i + n));
    i += n;
  }
  return rows.map((row) =>
    row.sort((a, b) => (mirror ? side(b.position) - side(a.position) : side(a.position) - side(b.position)))
  );
}
