/** Plays the match moments (shared/moments.ts) over the match centre. */
import type { Moment } from '../../shared/moments.ts';
import { isLiverpool } from '../../shared/teams.ts';
import { backOut, confetti, lerp, prog, puff, RED, text } from './draw.ts';
import { goal, stadium } from './net.ts';

type Ctx = CanvasRenderingContext2D;
type FullTime = Extract<Moment, { type: 'fulltime' }>;

/** Length of each animation in seconds; `still` is the plain card for people who turned motion off. */
const LENGTH = { goal: 2.1, kickoff: 4.8, fulltime: 4, still: 2.6 };

/** Fades the whole scene in over the first moments and out at the end. */
const fade = (g: Ctx, t: number, end: number) => {
  g.globalAlpha = prog(t, 0, 0.3) * (1 - prog(t, end - 0.4, end));
};

/** Calls `draw` with the seconds passed on every screen refresh, then `finish` once. Returns a function to end it early. */
function run(length: number, draw: (t: number) => void, finish: () => void): () => void {
  let raf = 0;
  let start: number | undefined;
  const stop = () => {
    cancelAnimationFrame(raf);
    finish();
  };
  const tick = (now: number) => {
    start ??= now;
    const t = (now - start) / 1000;
    if (t >= length) return stop();
    draw(t);
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return stop;
}

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------- kick-off: the panel's own countdown becomes the score ---------- */

/**
 * The parts of the header that move at kick-off, marked with data-k in MatchCenter.tsx: the countdown bar, the
 * score, the kick-off time, the row under the teams, the live clock under the score, and the photo behind it all.
 */
export type KickoffParts = Record<'bar' | 'score' | 'info' | 'row' | 'clock' | 'back', HTMLElement>;

/**
 * The countdown runs out where it sits, then the whole bar spins up to where the score goes. The red fades on the
 * way, and the numbers swap while the bar is edge-on and can't be seen. Without motion they swap with a plain fade.
 */
export function playKickoff(parts: KickoffParts, sideways: boolean, done: () => void): () => void {
  const { bar, score, info, row, clock, back } = parts;
  const still = calm();
  const ease = (k: number) => k * k * (3 - 2 * k);
  const middle = (el: HTMLElement) => el.getBoundingClientRect().top + el.offsetHeight / 2;
  const rise = middle(bar) - middle(score);
  // The bar takes up more room than the line that replaces it.
  const gap = bar.offsetTop + bar.offsetHeight - row.offsetHeight;
  const tiles = [...bar.children] as HTMLElement[];

  const draw = (t: number) => {
    const p = still ? prog(t, 3.1, 3.6) : ease(prog(t, 3.1, 4.5));
    const angle = p * 720;
    const swapped = angle >= 450; // edge-on at 450°
    const face = ((angle + 90) % 180) - 90; // turns the number round each half turn, so it never shows backwards
    const spin = `perspective(1000px) rotate${sideways ? 'Y' : 'X'}(${face}deg)`;
    const red = 1 - prog(p, 0.25, 0.55);
    tiles.forEach((tile, i) => {
      const [number, label] = tile.children as unknown as [HTMLElement, HTMLElement];
      tile.style.backgroundColor = `rgba(200,16,46,${0.9 * red})`;
      tile.style.boxShadow = red < 1 ? 'none' : '';
      label.style.opacity = String(1 - prog(p, 0, 0.12));
      if (i === 3) number.textContent = `0${Math.max(0, 3 - Math.floor(t))}`;
    });
    info.style.opacity = String(1 - prog(p, 0, 0.35));
    row.style.paddingBottom = `${gap * (1 - prog(p, 0.4, 1))}px`; // the header closes up once the bar has left
    row.style.opacity = clock.style.opacity = String(still ? p : prog(t, 4.4, 4.7));
    if (still) {
      bar.style.opacity = String(1 - prog(p, 0, 0.5));
      score.style.opacity = String(prog(p, 0.5, 1));
      return;
    }
    bar.style.width = `${lerp(bar.parentElement!.clientWidth, 150, Math.min(1, p * 2.4))}px`;
    bar.style.transform = `translateY(${-rise * p}px) ${spin} scale(${lerp(1, 1.5, p)})`;
    bar.style.opacity = swapped ? '0' : '1';
    score.style.transform = `translateY(${rise * (1 - p)}px) ${spin} scale(${lerp(2.2, 1, p)})`;
    score.style.opacity = swapped ? '1' : '0';
  };
  draw(0); // before the first paint, so the score never flashes up early
  // Keep the photo at this size from now on. Otherwise it rescales, and seems to drift, as the header closes up.
  Object.assign(back.style, { height: `${back.offsetHeight}px`, minHeight: '100%', bottom: 'auto' });
  return run(LENGTH.kickoff, draw, () => {
    for (const el of [score, row, clock]) el.removeAttribute('style');
    done();
  });
}

/* ---------- goals and full time: drawn on a canvas over the panel ---------- */

const crests = new Map<string, HTMLImageElement>();
/** Loads a team's sharp crest (safe to call again), or the small one if there isn't a sharp one. */
export function loadCrest(id: string): HTMLImageElement {
  let img = crests.get(id);
  if (!img) {
    img = new Image();
    img.onerror = () => {
      img!.onerror = null;
      img!.src = `crests/${id}.png`;
    };
    img.src = `crests-large/${id}.webp`;
    crests.set(id, img);
  }
  return img;
}

/** A team's crest ready to draw (null until loaded). Liverpool's is white, like in the match header. */
function crestPicture(id: string): HTMLCanvasElement | null {
  const img = loadCrest(id);
  if (!img.complete || !img.naturalWidth) return null;
  const pic = document.createElement('canvas');
  pic.width = img.naturalWidth;
  pic.height = img.naturalHeight;
  const g = pic.getContext('2d')!;
  g.drawImage(img, 0, 0);
  if (isLiverpool(id)) {
    g.globalCompositeOperation = 'source-in';
    g.fillStyle = '#fff';
    g.fillRect(0, 0, pic.width, pic.height);
  }
  return pic;
}

/** Draws a crest centred at x, y. */
function drawCrest(g: Ctx, pic: HTMLCanvasElement, x: number, y: number, size: number) {
  const k = size / Math.max(pic.width, pic.height);
  const [w, h] = [pic.width * k, pic.height * k] as const;
  g.save();
  g.shadowColor = 'rgba(0,0,0,.6)';
  g.shadowBlur = 24;
  g.shadowOffsetY = 8;
  g.imageSmoothingQuality = 'high';
  g.drawImage(pic, x - w / 2, y - h / 2, w, h);
  g.restore();
}

/** Full time: the winner's crest (both for a draw) and the final score, with confetti only for Liverpool. */
function fullTime(W: number, H: number, e: FullTime, end: number) {
  const back = stadium(W, H, e.lfc);
  const pics = new Map<string, HTMLCanvasElement | null>();
  return (g: Ctx, t: number) => {
    fade(g, t, end);
    g.drawImage(back, 0, 0, W, H);
    g.fillStyle = 'rgba(0,0,0,.35)';
    g.fillRect(0, 0, W, H);
    const pop = t > 0.25 ? backOut(prog(t, 0.25, 0.65)) : 0;
    const draw = e.crests.length > 1;
    const size = Math.min(W, H) * (draw ? 0.32 : 0.46);
    puff(g, W / 2, H * 0.37, size * 1.1, [
      [0, 'rgba(255,255,255,.22)'],
      [1, 'rgba(255,255,255,0)'],
    ]);
    e.crests.forEach((id, i) => {
      if (!pics.get(id)) pics.set(id, crestPicture(id));
      const pic = pics.get(id);
      if (pic) drawCrest(g, pic, W / 2 + (draw ? (i - 0.5) * size * 1.25 : 0), H * 0.37, size * pop);
    });
    if (e.lfc) confetti(g, W, H, t - 0.4, [RED, '#ff3b52', '#ffffff', '#f6eb61'], Math.round(W / 4) + 60);
    text(g, W, 'FULL TIME', W / 2, H * 0.08, 16, { alpha: prog(t, 0.2, 0.5), weight: 700, color: '#e5e7eb' });
    text(g, W, e.title, W / 2, H * 0.72, Math.min(60, W * 0.12), {
      weight: 900,
      italic: e.lfc,
      scale: t > 0.6 ? backOut(prog(t, 0.6, 0.95)) : 0,
    });
    text(g, W, e.score, W / 2, H * 0.87, Math.min(64, W * 0.17), { weight: 900, alpha: prog(t, 0.9, 1.2) });
  };
}

/** Calm version for people who turned motion off: a plain message that fades in and out. */
function stillCard(g: Ctx, W: number, H: number, t: number, e: Exclude<Moment, { type: 'kickoff' }>, end: number) {
  const w = Math.min(W * 0.86, 360);
  const [title, detail] = e.type === 'goal' ? ['Goal!', `${e.name}  ·  ${e.score}`] : [e.title, e.score];
  fade(g, t, end);
  g.fillStyle = e.lfc ? RED : '#1f2937';
  g.beginPath();
  g.roundRect((W - w) / 2, H * 0.42 - 56, w, 112, 14);
  g.fill();
  text(g, w, title!, W / 2, H * 0.42 - 18, 28);
  text(g, w, detail!, W / 2, H * 0.42 + 20, 17, { weight: 600 });
}

/** Plays a goal or full time over the whole web view, letting taps through. Returns a function to end it early. */
export function playOverlay(e: Exclude<Moment, { type: 'kickoff' }>): () => void {
  const canvas = document.createElement('canvas');
  const [W, H] = [innerWidth, innerHeight];
  const dpr = Math.min(2, devicePixelRatio || 1);
  const end = LENGTH[calm() ? 'still' : e.type];
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:50';
  document.body.append(canvas);
  const g = canvas.getContext('2d')!;
  const scene = calm()
    ? (g: Ctx, t: number) => stillCard(g, W, H, t, e, end)
    : e.type === 'goal'
      ? (g: Ctx, t: number) => goal(g, W, H, t, e, end)
      : fullTime(W, H, e, end);
  return run(
    end,
    (t) => {
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);
      g.save();
      scene(g, t);
      g.restore();
    },
    () => canvas.remove()
  );
}
