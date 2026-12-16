/** Liverpool's ESPN team ids, shared by the server and the web view. */
export const LIVERPOOL_IDS = { men: '364', women: '19971' } as const;

/** True for either Liverpool side's ESPN team id. */
export const isLiverpool = (teamId: string): boolean =>
  teamId === LIVERPOOL_IDS.men || teamId === LIVERPOOL_IDS.women;

/** Liverpool red, used for the home kit and whenever the kit isn't known yet. */
export const LFC_RED = 'c8102e';

/** Splits a hex colour (no '#') into [r, g, b]. */
const rgb = (hex: string): number[] => [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** True when two colours are close enough to be mistaken for each other (two reds, say). */
const clashes = (a: string, b: string): boolean => {
  const other = rgb(b);
  return Math.hypot(...rgb(a).map((v, i) => v - other[i]!)) < 90;
};

/** First of the opponent's colours that doesn't clash with Liverpool's, else dark slate or white. */
export const opponentColor = (liverpool: string, options: (string | undefined)[]): string =>
  [...options, '1f2937', 'ffffff'].find((c) => c && !clashes(c, liverpool))!;

/** True when white text would be unreadable on this colour (white, yellow or sky-blue kits). */
export const isLightColor = (hex: string): boolean => {
  const [r, g, b] = rgb(hex) as [number, number, number];
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.65;
};
