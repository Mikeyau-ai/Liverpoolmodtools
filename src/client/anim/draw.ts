/** Shared drawing parts for the match animations: timing, football, text, confetti. */
export const RED = '#c8102e';
const FONT = 'system-ui, "Segoe UI", Roboto, sans-serif';

type Vec = [number, number, number];
type Ctx = CanvasRenderingContext2D;

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
/** Progress 0–1 of t between a and b. */
export const prog = (t: number, a: number, b: number) => clamp((t - a) / (b - a));
export const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
export const easeOut = (k: number) => 1 - (1 - k) ** 3;
/** Overshoots past 1, then settles: gives text and cards their "slam". */
export const backOut = (k: number) => 1 + 2.7 * (k - 1) ** 3 + 1.7 * (k - 1) ** 2;
/** Repeatable random numbers, so every replay of a scene is the same. */
export const rng = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

/* ---------- football: a real pentagon/hexagon pattern, rotated in 3D ---------- */

const PHI = (1 + Math.sqrt(5)) / 2;
const norm = (v: Vec): Vec => {
  const l = Math.hypot(...v);
  return [v[0] / l, v[1] / l, v[2] / l];
};
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const CENTRES: Vec[] = [];
for (const a of [1, -1]) for (const b of [PHI, -PHI]) CENTRES.push([0, a, b], [a, b, 0], [b, 0, a]);
/** Each black panel: its centre, its five corners in order, and the seams to neighbouring panels. */
const PANELS = CENTRES.map((c) => {
  const n = norm(c);
  const u = norm(cross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  const w = cross(n, u);
  const angle = (p: Vec) => Math.atan2(dot(p, w), dot(p, u));
  const around = CENTRES.filter((o) => o !== c && Math.hypot(o[0] - c[0], o[1] - c[1], o[2] - c[2]) < 2.1).sort(
    (p, q) => angle(p) - angle(q)
  );
  const mix = (o: Vec, k: number) => norm([lerp(c[0], o[0], k), lerp(c[1], o[1], k), lerp(c[2], o[2], k)]);
  return {
    n,
    corners: around.map((o) => mix(o, 1 / 3)),
    seams: around.map((o): [Vec, Vec] => [mix(o, 1 / 3), mix(o, 2 / 3)]),
  };
});

/** Draws the ball at x, y with radius r, rolled by `spin` radians around a tilted axis. */
export function drawBall(g: Ctx, x: number, y: number, r: number, spin: number) {
  if (r < 1) return;
  const [cs, sn, ct, st] = [Math.cos(spin), Math.sin(spin), Math.cos(0.5), Math.sin(0.5)] as const;
  const rot = ([a, b, c]: Vec): Vec => {
    const y1 = b * cs - c * sn;
    return [a * ct - y1 * st, a * st + y1 * ct, b * sn + c * cs];
  };
  g.save();
  g.translate(x, y);
  g.beginPath();
  g.arc(0, 0, r, 0, 7);
  g.fillStyle = '#f7f7f5';
  g.fill();
  g.clip();
  g.strokeStyle = 'rgba(40,40,45,.55)';
  g.lineWidth = Math.max(0.5, r * 0.035);
  g.fillStyle = '#17181c';
  for (const p of PANELS) {
    if (rot(p.n)[2] < -0.25) continue;
    g.beginPath();
    for (const [a, b] of p.seams) {
      const [A, B] = [rot(a), rot(b)];
      if (A[2] > 0 || B[2] > 0) {
        g.moveTo(A[0] * r, A[1] * r);
        g.lineTo(B[0] * r, B[1] * r);
      }
    }
    g.stroke();
    g.beginPath();
    for (const c of p.corners) {
      const q = rot(c);
      const k = q[2] < 0 ? 1 / Math.hypot(q[0], q[1]) : 1; // corners round the back sit on the rim
      g.lineTo(q[0] * r * k, q[1] * r * k);
    }
    g.fill();
  }
  const shade = g.createRadialGradient(-r * 0.35, -r * 0.45, r * 0.1, 0, 0, r * 1.05);
  shade.addColorStop(0, 'rgba(255,255,255,.35)');
  shade.addColorStop(0.5, 'rgba(0,0,0,0)');
  shade.addColorStop(1, 'rgba(0,0,0,.6)');
  g.fillStyle = shade;
  g.fillRect(-r, -r, 2 * r, 2 * r);
  g.restore();
}

/* ---------- text, score and effects ---------- */

/** Centred text with a soft shadow, shrunk to fit the panel. */
export function text(
  g: Ctx,
  W: number,
  str: string,
  x: number,
  y: number,
  size: number,
  { color = '#fff', weight = 800, alpha = 1, scale = 1, italic = false } = {}
) {
  if (!str || alpha <= 0 || scale <= 0) return;
  g.save();
  g.globalAlpha *= alpha;
  g.translate(x, y);
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = `${italic ? 'italic ' : ''}${weight} ${size}px ${FONT}`;
  const fit = scale * Math.min(1, (W * 0.92) / g.measureText(str).width);
  g.scale(fit, fit);
  g.shadowColor = 'rgba(0,0,0,.6)';
  g.shadowBlur = 12;
  g.shadowOffsetY = 2;
  g.fillStyle = color;
  g.fillText(str, 0, 0);
  g.restore();
}

/** Score in a rounded pill. */
export function scorePill(
  g: Ctx,
  score: string,
  x: number,
  y: number,
  size: number,
  k: number,
  fg: string,
  bg: string
) {
  if (k <= 0) return;
  g.save();
  g.translate(x, y);
  g.scale(k, k);
  g.font = `900 ${size}px ${FONT}`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const w = g.measureText(score).width + size * 1.3;
  const h = size * 1.6;
  g.fillStyle = bg;
  g.shadowColor = 'rgba(0,0,0,.5)';
  g.shadowBlur = 14;
  g.beginPath();
  g.roundRect(-w / 2, -h / 2, w, h, h / 2);
  g.fill();
  g.shadowBlur = 0;
  g.fillStyle = fg;
  g.fillText(score, 0, size * 0.05);
  g.restore();
}

/** Confetti from both bottom corners, t seconds after the burst. */
export function confetti(g: Ctx, W: number, H: number, t: number, colours: string[], n: number) {
  if (t <= 0) return;
  const r = rng(7);
  for (let i = 0; i < n; i++) {
    const side = i % 2 ? -1 : 1;
    const [wait, speed, lean, spin, size, sway] = [
      r() * 0.5,
      0.75 + r() * 0.75,
      0.1 + r() * 0.75,
      r() * 12,
      5 + r() * 6,
      r() * 6,
    ] as const;
    const colour = colours[Math.floor(r() * colours.length)]!;
    const s = t - wait;
    if (s <= 0) continue;
    const drag = 1 - Math.exp(-2.1 * s);
    const x = (side > 0 ? -10 : W + 10) + side * lean * W * 0.85 * drag + Math.sin(s * 3 + sway) * 10;
    const y = H + 10 - speed * H * 0.95 * drag + 75 * s * s;
    if (y > H + 20) continue;
    g.save();
    g.translate(x, y);
    g.rotate(spin + s * 4);
    g.scale(1, Math.cos(s * 7 + spin));
    g.fillStyle = colour;
    g.fillRect(-size / 2, -size / 3, size, size * 0.66);
    g.restore();
  }
}

/** A soft round glow or puff of smoke: colours are [position, css colour] pairs. */
export function puff(g: Ctx, x: number, y: number, r: number, stops: [number, string][]) {
  const p = g.createRadialGradient(x, y, 0, x, y, r);
  for (const [at, colour] of stops) p.addColorStop(at, colour);
  g.fillStyle = p;
  g.beginPath();
  g.arc(x, y, r, 0, 7);
  g.fill();
}

/** Shakes everything drawn after it, fading out s seconds after the impact. */
export function shake(g: Ctx, t: number, s: number, size: number, decay: number) {
  if (s <= 0) return;
  const q = Math.exp(-decay * s) * size;
  g.translate(Math.sin(t * 88) * q, Math.cos(t * 75) * q);
}
