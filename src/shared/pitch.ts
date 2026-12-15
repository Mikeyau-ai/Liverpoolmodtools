import type { LineupPlayer } from './api.ts';

/**
 * Pitch depth for an ESPN position code: 0 GK, 1 defence, 2 midfield,
 * 3 attacking midfield / wingers, 4 forwards. ESPN's formationPlace numbers
 * are not in line order (e.g. place 4 is a holding mid), so we use positions.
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
 */
export function formationRows(
  formation: string,
  starters: LineupPlayer[],
  mirror = false
): LineupPlayer[][] {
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
