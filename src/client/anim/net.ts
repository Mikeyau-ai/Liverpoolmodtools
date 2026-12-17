/** Close-up goal: a big ball flies into a simulated net, seen from behind it at an angle. */
import { isLightColor } from '../../shared/teams.ts';
import { backOut, drawBall, easeOut, lerp, prog, puff, RED, rng, scorePill, text, shake } from './draw.ts';

type Ctx = CanvasRenderingContext2D;
/** What the goal shows: scorer, score, the scorers' kit colour (hex, no '#'), and whether it was Liverpool. */
export type Goal = { lfc: boolean; name: string; score: string; color: string };
type Net = { now: Float32Array; before: Float32Array; steps: number };
/** A spot on screen: [x, y, scale, nearness]. */
type Spot = [number, number, number, number];

const HIT = 0.3; // seconds until the ball reaches the net
const BALL = 0.55; // ball radius; all distances below use the same scale
const DEEP = 1.75; // how far the ball drags the net
const VIEW = 0.72; // angle of the camera away from straight on, radians

/* ---------- the net: a cloth of points joined by threads, pinned round the edge ---------- */

const GAP = 0.2;
const [COLS, ROWS, LEFT, TOP] = [39, 27, -2.6, -2.6] as const;
const STEP = 1 / 120;

/** A flat net at rest. Each point is x (along the goal line), y (down) and z (the way the ball travels). */
function makeNet(): Net {
  const now = new Float32Array(COLS * ROWS * 3);
  for (let r = 0; r < ROWS; r++)
    for (let c = 0; c < COLS; c++) now.set([LEFT + c * GAP, TOP + r * GAP, 0], (r * COLS + c) * 3);
  return { now, before: now.slice(), steps: 0 };
}

/** Where the ball is at time t: straight in, slowed by the net, pushed back a little, then drops. */
function ballAt(t: number) {
  const s = t - HIT;
  if (s < 0) return { x: s * 1.2, y: -s * 1.6, z: s * 11 - BALL };
  const stretch = easeOut(prog(s, 0, 0.3));
  const back = prog(s, 0.3, 0.8);
  const fall = Math.max(0, s - 0.38);
  return { x: 0, y: 7 * fall * fall, z: lerp(-BALL, DEEP - BALL, stretch) - 0.55 * back * back * (3 - 2 * back) };
}

/** Moves the net on by one step: momentum, the ball pushing it, then pulling each thread back to length. */
function stepNet(net: Net, t: number) {
  const { now, before } = net;
  const ball = ballAt(t);
  for (let r = 1; r < ROWS - 1; r++)
    for (let c = 1; c < COLS - 1; c++) {
      const i = (r * COLS + c) * 3;
      for (let a = 0; a < 3; a++) {
        const v = (now[i + a]! - before[i + a]!) * 0.975;
        before[i + a] = now[i + a]!;
        now[i + a]! += v + (a === 1 ? 2.5 * STEP * STEP : 0);
      }
    }
  const pinned = (r: number, c: number) => r === 0 || c === 0 || r === ROWS - 1 || c === COLS - 1;
  /** Keeps the thread between points i and j close to its length; nets only resist being stretched. */
  const pull = (i: number, j: number, fi: number, fj: number) => {
    const dx = now[j]! - now[i]!;
    const dy = now[j + 1]! - now[i + 1]!;
    const dz = now[j + 2]! - now[i + 2]!;
    const d = Math.hypot(dx, dy, dz);
    const rest = GAP * 1.04;
    if (d <= rest || fi + fj === 0) return;
    const k = (d - rest) / d / (fi + fj);
    now[i]! += dx * k * fi;
    now[i + 1]! += dy * k * fi;
    now[i + 2]! += dz * k * fi;
    now[j]! -= dx * k * fj;
    now[j + 1]! -= dy * k * fj;
    now[j + 2]! -= dz * k * fj;
  };
  for (let pass = 0; pass < 8; pass++) {
    for (let r = 0; r < ROWS; r++)
      for (let c = 0; c < COLS; c++) {
        const i = (r * COLS + c) * 3;
        const f = pinned(r, c) ? 0 : 1;
        if (c < COLS - 1) pull(i, i + 3, f, pinned(r, c + 1) ? 0 : 1);
        if (r < ROWS - 1) pull(i, i + COLS * 3, f, pinned(r + 1, c) ? 0 : 1);
      }
    for (let i = 0; i < now.length; i += 3) {
      // the net can't pass through the ball
      const d2 = (now[i]! - ball.x) ** 2 + (now[i + 1]! - ball.y) ** 2;
      const R = BALL * 1.03;
      if (d2 < R * R) now[i + 2] = Math.max(now[i + 2]!, ball.z + Math.sqrt(R * R - d2));
    }
  }
}

/** The honeycomb pattern: thread ends as [column, row] positions on the cloth. */
const THREADS = (() => {
  const out: [[number, number], [number, number]][] = [];
  const s = 1; // side of each hexagon, in cloth squares
  const h = Math.sqrt(3) / 2;
  for (let j = 0; j * h * s < ROWS; j++)
    for (let i = -1; i * 3 * s < COLS; i++) {
      const x = (i * 3 + (j % 2 ? 1.5 : 0)) * s;
      const y = j * h * s;
      out.push(
        [
          [x, y],
          [x + s, y],
        ],
        [
          [x + s, y],
          [x + 1.5 * s, y + h * s],
        ],
        [
          [x, y],
          [x - 0.5 * s, y + h * s],
        ]
      );
    }
  const inside = ([x, y]: [number, number]) => x >= 0 && y >= 0 && x <= COLS - 1 && y <= ROWS - 1;
  return out.filter(([a, b]) => inside(a) && inside(b));
})();

/* ---------- drawing ---------- */

/** Out-of-focus stadium at night, drawn once per play. */
export function stadium(W: number, H: number, lfc: boolean) {
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  const r = rng(5);
  const sky = g.createLinearGradient(0, 0, 0, H);
  const shades: [number, string][] = lfc
    ? [
        [0, '#1a0509'],
        [0.35, '#5c0c1b'],
        [0.62, '#35080f'],
        [0.66, '#12351f'],
        [1, '#06140c'],
      ]
    : [
        [0, '#050b1c'],
        [0.35, '#12295a'],
        [0.62, '#0c1a38'],
        [0.66, '#12351f'],
        [1, '#06140c'],
      ];
  for (const [at, colour] of shades) sky.addColorStop(at, colour);
  g.fillStyle = sky;
  g.fillRect(0, 0, W, H);
  for (let i = 0; i < 150; i++) {
    // crowd
    const colour = lfc
      ? ['230,60,70', '255,190,180', '150,15,35'][i % 3]
      : ['120,150,220', '210,220,255', '60,80,150'][i % 3];
    puff(g, r() * W, H * (0.3 + r() * 0.33), 5 + r() * 13, [
      [0, `rgba(${colour},.28)`],
      [1, `rgba(${colour},0)`],
    ]);
  }
  for (const x of [0.12, 0.85])
    puff(g, W * x, H * 0.08, H * 0.3, [
      [0, 'rgba(255,255,255,.85)'],
      [0.15, 'rgba(220,230,255,.4)'],
      [1, 'rgba(200,215,255,0)'],
    ]);
  return c;
}

/** Red flares lit in the crowd, with smoke drifting up, s seconds after the ball goes in. */
function flares(g: Ctx, W: number, H: number, s: number) {
  const r = rng(11);
  const places: [number, number, number][] = [
    [0.1, 0.6, 0],
    [0.9, 0.58, 0.07],
    [0.36, 0.63, 0.14],
    [0.68, 0.64, 0.2],
  ];
  places.forEach(([fx, fy, wait]) => {
    const [x, y, lit] = [W * fx, H * fy, s - wait] as const;
    for (let n = 0; n < 11; n++) {
      // smoke, oldest puffs highest
      const [drift, size, late] = [r() - 0.5, 0.7 + r() * 0.6, n * 0.11] as const;
      const age = lit - late;
      if (age <= 0) continue;
      const rise = 1 - Math.exp(-1.5 * age);
      const a = 0.42 * Math.min(1, age * 6) * Math.exp(-0.5 * age);
      puff(g, x + drift * W * 0.4 * rise, y - H * 0.6 * rise, Math.min(W, H) * (0.06 + 0.17 * rise) * size, [
        [0, `rgba(${n % 2 ? '245,60,70' : '120,5,22'},${a})`],
        [0.6, `rgba(${n % 2 ? '205,20,42' : '90,0,16'},${a * 0.5})`],
        [1, 'rgba(110,0,20,0)'],
      ]); // light and dark puffs give the smoke shape
    }
    if (lit <= 0) return;
    const glow = Math.min(1, lit * 12) * (0.85 + 0.15 * Math.sin(lit * 60 + fx * 20)); // flickers
    puff(g, x, y, H * 0.16 * glow, [
      [0, 'rgba(255,245,225,1)'],
      [0.1, 'rgba(255,170,130,.95)'],
      [0.35, 'rgba(255,50,50,.5)'],
      [1, 'rgba(255,20,40,0)'],
    ]);
  });
}

/** Gold and red sparks bursting from where the ball hits the net. */
function sparks(g: Ctx, x: number, y: number, size: number, s: number) {
  if (s <= 0 || s > 0.75) return;
  const r = rng(21);
  g.lineCap = 'round';
  for (let n = 0; n < 44; n++) {
    const [angle, speed, colour] = [
      r() * Math.PI * 2,
      0.5 + r() * 1.3,
      ['255,236,150', '255,255,255', '255,80,80'][n % 3],
    ] as const;
    /** Distance flown along x and y at a given age, slowing down and falling. */
    const at = (age: number): [number, number] => {
      const d = size * 2.6 * speed * (1 - Math.exp(-5 * age));
      return [x + Math.cos(angle) * d, y + Math.sin(angle) * d + size * 2.2 * age * age];
    };
    g.strokeStyle = `rgba(${colour},${1 - s / 0.75})`;
    g.lineWidth = size * 0.035;
    g.beginPath();
    g.moveTo(...at(Math.max(0, s - 0.05)));
    g.lineTo(...at(s));
    g.stroke();
  }
}

/** One net and background per canvas, so a replay always starts fresh. */
const scenes = new WeakMap<Ctx, { net: Net; back: HTMLCanvasElement }>();

/** Draws the close-up goal at time t. */
export function goal(g: Ctx, W: number, H: number, t: number, e: Goal, end: number) {
  if (!scenes.has(g)) scenes.set(g, { net: makeNet(), back: stadium(W, H, e.lfc) });
  const { net, back } = scenes.get(g)!;
  while (net.steps * STEP < t) stepNet(net, net.steps++ * STEP);

  const unit = Math.min(W, H) * 0.42;
  const [cos, sin] = [Math.cos(VIEW), Math.sin(VIEW)] as const;
  /** 3D position to the screen. */
  const see = (x: number, y: number, z: number): Spot => {
    const near = z * cos - x * sin;
    const k = (unit * 5.5) / Math.max(1, 5.5 - near);
    return [W * 0.5 + (x * cos + z * sin - 0.75) * k, H * 0.4 + y * k, k, near];
  };
  g.globalAlpha = prog(t, 0, 0.15) * (1 - prog(t, end - 0.25, end));
  const s = t - HIT;
  if (e.lfc) shake(g, t, s, 8, 7);
  g.drawImage(back, -12, -12, W + 24, H + 24);
  if (e.lfc) flares(g, W, H, s);

  // Goal frame behind the net, softly out of focus.
  const frame = [see(-2.4, 2.4, -1.3), see(-2.4, -1.75, -1.3), see(3.6, -1.75, -1.3), see(3.6, 2.4, -1.3)];
  g.lineJoin = 'round';
  for (const w of [0.36, 0.32, 0.28, 0.24, 0.2, 0.16, 0.12, 0.08]) {
    g.strokeStyle = 'rgba(235,240,250,.1)';
    g.lineWidth = unit * w;
    g.beginPath();
    frame.forEach(([x, y], i) => g[i ? 'lineTo' : 'moveTo'](x, y));
    g.stroke();
  }

  const b = ballAt(t);
  const [bx, by, bk, bNear] = see(b.x, b.y, b.z);
  /** Position of a spot on the cloth, between its four nearest points. */
  const on = ([c, r]: [number, number]): Spot => {
    const [c0, r0] = [Math.min(COLS - 2, Math.floor(c)), Math.min(ROWS - 2, Math.floor(r))] as const;
    const [u, v, i] = [c - c0, r - r0, (r0 * COLS + c0) * 3] as const;
    const p = (n: number) => net.now[i + n]!;
    const at = (a: number) => lerp(lerp(p(a), p(3 + a), u), lerp(p(COLS * 3 + a), p(COLS * 3 + 3 + a), u), v);
    return see(at(0), at(1), at(2));
  };
  const behind: [Spot, Spot][] = [];
  const front: [Spot, Spot][] = [];
  for (const [p, q] of THREADS) {
    const [A, B] = [on(p), on(q)];
    (A[3] + B[3] > 2 * bNear ? front : behind).push([A, B]);
  }
  /** Draws threads as cord: a dark edge with a pale line on top, thicker when nearer. */
  const cords = (list: [Spot, Spot][]) => {
    g.lineCap = 'round';
    for (const [colour, w] of [
      ['rgba(0,0,0,.45)', 0.034],
      ['#e9edf5', 0.02],
    ] as const) {
      g.strokeStyle = colour;
      for (const [size, thickness] of [0.7, 1, 1.5].entries()) {
        // three thicknesses keeps this to a few strokes
        g.lineWidth = unit * w * thickness;
        g.beginPath();
        for (const [A, B] of list)
          if ((A[2] > unit * 1.25 ? 2 : A[2] > unit * 0.85 ? 1 : 0) === size) {
            g.moveTo(A[0], A[1]);
            g.lineTo(B[0], B[1]);
          }
        g.stroke();
      }
    }
  };
  cords(behind);
  drawBall(g, bx, by, b.z > -8 ? BALL * bk : 0, t < HIT ? t * 13 : HIT * 13 + 1.6 * easeOut(prog(t, HIT, HIT + 1.2)));
  cords(front);

  if (e.lfc) sparks(g, bx, by, unit, s);
  if (e.lfc && s > 0) {
    g.fillStyle = `rgba(255,255,255,${0.35 * Math.exp(-9 * s)})`;
    g.fillRect(0, 0, W, H);
  }
  const k = prog(s, 0.5, 0.75);
  if (k <= 0) return;
  const colour = e.lfc ? RED : `#${e.color}`;
  const shade = g.createLinearGradient(0, H * 0.55, 0, H); // keeps the words readable over the net
  shade.addColorStop(0, 'rgba(0,0,0,0)');
  shade.addColorStop(0.45, `rgba(0,0,0,${0.75 * k})`);
  shade.addColorStop(1, `rgba(0,0,0,${0.85 * k})`);
  g.fillStyle = shade;
  g.fillRect(0, H * 0.55, W, H * 0.45);
  if (e.lfc)
    puff(g, W / 2, H * 0.81, H * 0.34 * k, [
      [0, `rgba(230,25,50,${0.6 * k})`],
      [1, 'rgba(200,16,46,0)'],
    ]); // red glow behind the word
  text(g, W, e.lfc ? 'GOAL!' : 'Goal', W / 2, H * 0.81, e.lfc ? 72 : 40, {
    weight: 900,
    italic: e.lfc,
    scale: backOut(k),
    alpha: k,
  });
  scorePill(
    g,
    `${e.name}  ${e.score}`,
    W / 2,
    H * 0.925,
    19,
    easeOut(k),
    isLightColor(colour.slice(1)) ? '#111827' : '#fff',
    colour
  );
}
