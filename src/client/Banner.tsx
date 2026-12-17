/**
 * Match centre header art: a blurred stadium crowd, a striped pitch and a
 * paint-brush splash in each team's colour behind its crest. Everything is
 * drawn in code from the team colours, so it works for any opponent and
 * needs no images.
 */
import { useId } from 'react';
import type { TeamLite } from '../shared/api.ts';

/** Shirt-ish colours for fans who aren't wearing either kit. */
const NEUTRAL_FANS = [
  '#e5e7eb',
  '#9ca3af',
  '#4b5563',
  '#1f2937',
  '#d6b89c',
  '#8d6748',
];

/** Small seeded random generator, so the crowd looks the same on every render. */
function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

/** Team colour as #rrggbb, lifted to grey if it's too dark to see on the night-time backdrop. */
function visibleColor(hex: string): string {
  const n = parseInt(hex, 16);
  if (Number.isNaN(n)) return '#9ca3af';
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return luminance < 0.12 ? '#9ca3af' : `#${hex.padStart(6, '0')}`;
}

/**
 * What sits behind the splashes:
 * - 'photo': a blurred real stadium photo bundled with the app (public/banner/stadium.jpg,
 *   Anfield, the Kop at night, supplied by the r/LiverpoolFC mods).
 * - 'drawn': the crowd and pitch drawn in code below (fallback).
 */
const BACKDROP_STYLE: 'photo' | 'drawn' = 'photo';

/** Full-bleed backdrop for the header; place inside a `relative overflow-hidden` parent. */
export function BannerBackdrop({
  home,
  away,
}: {
  home: TeamLite;
  away: TeamLite;
}) {
  const homeColor = visibleColor(home.color);
  const awayColor = visibleColor(away.color);
  return (
    <div
      data-k="back"
      className="pointer-events-none absolute inset-0 bg-[#0c0f1a]"
      aria-hidden
    >
      {BACKDROP_STYLE === 'photo' ? (
        <StadiumPhoto />
      ) : (
        <>
          <Crowd homeColor={homeColor} awayColor={awayColor} />
          <Pitch />
        </>
      )}
      <Splash color={homeColor} side="left" />
      <Splash color={awayColor} side="right" />
      {/* Darken the middle so the countdown and score stay readable. */}
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_45%_70%_at_50%_50%,rgba(0,0,0,.55),transparent)]" />
    </div>
  );
}

/**
 * Real stadium photo, out of focus and darkened so it reads as atmosphere.
 * Cropped to the stands and pitch (the photo's foreground heads stay out of
 * view) and scaled up slightly so the blur doesn't leave soft edges.
 */
function StadiumPhoto() {
  return (
    <div
      className="absolute inset-0 origin-bottom scale-110 bg-cover bg-[position:50%_100%] blur-[1px] brightness-[.75] saturate-[1.15]"
      style={{ backgroundImage: 'url(banner/stadium.jpg)' }}
    />
  );
}

/** Out-of-focus stands: rows of coloured dots (fans), mostly in the two teams' colours. */
function Crowd({
  homeColor,
  awayColor,
}: {
  homeColor: string;
  awayColor: string;
}) {
  const rand = seeded(7);
  const fans = [];
  // Rows get slightly bigger towards the front, like tiers of a stand.
  for (let row = 0; row < 9; row++) {
    const y = 4 + row * 7;
    const r = 1.6 + row * 0.18;
    for (let x = rand() * 4; x < 200; x += 3.2 + rand() * 2) {
      const pick = rand();
      // Home fans fill the left of the ground, away fans cluster on the right.
      const fill =
        pick < 0.45
          ? x < 140
            ? homeColor
            : awayColor
          : pick < 0.6
            ? x > 150
              ? awayColor
              : homeColor
            : NEUTRAL_FANS[Math.floor(rand() * NEUTRAL_FANS.length)];
      fans.push(
        <circle
          key={fans.length}
          cx={x}
          cy={y + rand() * 3}
          r={r}
          fill={fill}
        />
      );
    }
  }
  return (
    <svg
      viewBox="0 0 200 72"
      preserveAspectRatio="xMidYMid slice"
      className="absolute inset-x-0 top-0 h-[78%] w-full opacity-55 blur-[2.5px] [mask-image:linear-gradient(to_bottom,#000_55%,transparent)]"
    >
      {fans}
    </svg>
  );
}

/** Striped grass along the bottom, with a touchline and an advertising-board glow above it. */
function Pitch() {
  return (
    <div className="absolute inset-x-0 bottom-0 h-[30%]">
      <div className="absolute inset-x-0 -top-1 h-1 bg-white/10 blur-[1px]" />
      <div className="absolute inset-0 bg-[repeating-linear-gradient(90deg,#1f6b2c_0_30px,#1a5e26_30px_60px)] [mask-image:linear-gradient(to_bottom,transparent,#000_45%)]" />
      <div className="absolute inset-x-0 top-[38%] h-px bg-white/25" />
    </div>
  );
}

/**
 * Which splash to draw behind the crests:
 * - 'patch': a dense painted patch centred on each crest, like matchday graphics (current).
 * - 'streaks': diagonal strokes sweeping in from the header's outer edges (earlier version).
 */
const SPLASH_STYLE: 'patch' | 'streaks' = 'patch';

/** Paint splash in one team's colour behind its crest, in the style chosen above. */
function Splash({ color, side }: { color: string; side: 'left' | 'right' }) {
  // useId output can contain characters that break url(#id), so keep it to safe ones.
  const id = `brush${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  return SPLASH_STYLE === 'patch' ? (
    <PatchSplash id={id} color={color} side={side} />
  ) : (
    <StreakSplash id={id} color={color} side={side} />
  );
}

type SplashProps = { id: string; color: string; side: 'left' | 'right' };

/**
 * Brush filter shared by both styles. Strokes are drawn horizontally and their
 * group rotated, so the stretched noise runs along each stroke as bristle
 * marks; a second noise roughens the edges.
 */
function BrushFilter({ id }: { id: string }) {
  return (
    <filter id={id} x="-20%" y="-20%" width="140%" height="140%">
      {/* Ragged edges. */}
      <feTurbulence
        type="fractalNoise"
        baseFrequency="0.05"
        numOctaves="2"
        seed="3"
        result="edge"
      />
      <feDisplacementMap
        in="SourceGraphic"
        in2="edge"
        scale="10"
        result="rough"
      />
      {/* Long thin streaks (bristle marks) cut out of the paint. */}
      <feTurbulence
        type="fractalNoise"
        baseFrequency="0.012 0.4"
        numOctaves="2"
        seed="8"
        result="streak"
      />
      <feColorMatrix
        in="streak"
        type="matrix"
        values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  4 0 0 0 -1.3"
        result="bristles"
      />
      <feComposite in="rough" in2="bristles" operator="in" />
    </filter>
  );
}

/**
 * Square splash centred on the crest (60px in from the header edge = middle of
 * the crest column). Kept square so it never stretches with the header's shape.
 */
function PatchSplash({ id, color, side }: SplashProps) {
  // [path, opacity]: short overlapping strokes so the middle is solid and the edges are dry-brushed.
  const strokes: [string, number][] = [
    ['M10 62 Q80 50 150 58 L156 100 Q80 112 6 98 Z', 0.95],
    ['M0 50 Q70 42 142 46 L146 58 Q70 64 2 62 Z', 0.8],
    ['M14 100 Q80 96 152 102 L148 114 Q80 122 18 112 Z', 0.75],
    ['M30 38 Q90 32 132 36 L134 43 Q90 48 30 45 Z', 0.55],
    ['M26 116 Q90 114 138 118 L136 125 Q90 130 28 123 Z', 0.5],
    ['M-10 74 Q80 69 172 73 L174 77 Q80 81 -10 79 Z', 0.6],
  ];
  // [cx, cy, r]: spatter flicked off towards the outer corner.
  const drops: [number, number, number][] = [
    [20, 140, 2.4],
    [10, 122, 1.5],
    [36, 152, 1.3],
    [146, 22, 2],
    [156, 38, 1.2],
    [132, 10, 1.4],
  ];
  return (
    <svg
      viewBox="0 0 160 160"
      className={`absolute top-1/2 aspect-square h-[112%] -translate-y-1/2 ${
        side === 'left'
          ? 'left-[60px] -translate-x-1/2'
          : 'right-[60px] translate-x-1/2 -scale-x-100'
      }`}
    >
      <defs>
        <BrushFilter id={id} />
        <radialGradient id={`${id}glow`}>
          <stop offset="0" stopColor={color} stopOpacity="0.45" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </radialGradient>
      </defs>
      {/* Soft glow so the patch blends into the crowd instead of sitting on it. */}
      <circle cx="80" cy="80" r="78" fill={`url(#${id}glow)`} />
      <g filter={`url(#${id})`} fill={color} transform="rotate(-36 80 80)">
        {strokes.map(([d, opacity]) => (
          <path key={d} d={d} opacity={opacity} />
        ))}
      </g>
      <g fill={color} opacity={0.8}>
        {drops.map(([cx, cy, r]) => (
          <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={r} />
        ))}
      </g>
    </svg>
  );
}

/** Earlier style: diagonal strokes and spatter sweeping in from the outer edge of the header. */
function StreakSplash({ id, color, side }: SplashProps) {
  // [path, opacity]: tapered horizontal strokes, thickest one behind the crest.
  const strokes: [string, number][] = [
    ['M-40 58 Q80 42 236 52 L244 78 Q80 104 -40 98 Z', 0.95],
    ['M-30 104 Q80 96 222 102 L228 109 Q80 122 -30 118 Z', 0.75],
    ['M-20 34 Q70 28 204 32 L208 38 Q70 46 -20 44 Z', 0.6],
    ['M0 128 Q90 124 186 128 L190 132 Q90 140 0 138 Z', 0.5],
    ['M-40 12 Q40 8 152 12 L156 15 Q40 20 -40 19 Z', 0.4],
  ];
  // [cx, cy, r]: paint spatter flicked off the end of the strokes.
  const drops: [number, number, number][] = [
    [176, 22, 3],
    [190, 42, 2],
    [160, 6, 2],
    [146, 28, 1.3],
    [194, 70, 1.5],
    [122, 4, 1.6],
    [184, 86, 1.1],
    [30, 146, 1.8],
    [10, 126, 1.3],
  ];
  return (
    <svg
      viewBox="0 0 200 160"
      preserveAspectRatio="none"
      className={`absolute -top-[10%] h-[120%] w-[46%] ${side === 'left' ? '-left-[8%]' : '-right-[8%] -scale-x-100'}`}
    >
      <defs>
        <BrushFilter id={id} />
      </defs>
      <g filter={`url(#${id})`} fill={color} transform="rotate(-36 100 80)">
        {strokes.map(([d, opacity]) => (
          <path key={d} d={d} opacity={opacity} />
        ))}
      </g>
      <g fill={color} opacity={0.8}>
        {drops.map(([cx, cy, r]) => (
          <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={r} />
        ))}
      </g>
    </svg>
  );
}
