/** Match centre: header, prediction poll / score picker, Remind Me, and the tabs. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { navigateTo } from '@devvit/web/client';
import type {
  FeedItem,
  FormGame,
  HeadToHeadGame,
  Lineup,
  MatchCenterResponse,
  CommunityRatings,
  LeagueTable,
  Prediction,
  PredictionChoice,
  PredictorLeague,
  ScorePick,
} from '../shared/api.ts';
import { momentBetween } from '../shared/moments.ts';
import { formationRows } from '../shared/pitch.ts';
import { formTotals } from '../shared/preview.ts';
import { isLightColor, isLiverpool } from '../shared/teams.ts';
import { loadCrest, playKickoff, playOverlay, type KickoffParts } from './anim/play.ts';
import { apiFetch, fmtDate, fmtTime, KIND_ICON, openExpanded, useInline, usePolling } from './lib.ts';
import { BannerBackdrop } from './Banner.tsx';
import { Notice, ScoreOrTime, TeamBadge } from './ui.tsx';

type Tab = 'Preview' | 'Summary' | 'Feed' | 'Stats' | 'Lineup' | 'Last 5' | 'Tables' | 'Ratings';

/**
 * Tabs for this match. Before kick-off the live tabs would be empty, so a Preview takes their
 * place; after that it's the fixed five. Tables / Ratings are added when switched on and relevant.
 */
function tabsFor(d: MatchCenterResponse): Tab[] {
  const tabs: Tab[] =
    d.card.state === 'pre' ? ['Preview', 'Lineup', 'Last 5'] : ['Summary', 'Feed', 'Stats', 'Lineup', 'Last 5'];
  if (d.features?.table || d.features?.predictor) tabs.push('Tables');
  if (d.ratings && d.card.state === 'post') tabs.unshift('Ratings');
  return tabs;
}


/** Every 20s while live or about to start; otherwise every 2 minutes. */
const interval = (d: MatchCenterResponse | null) => {
  if (!d) return 120_000;
  // Minutes until kick-off (negative once it's due). Late starts are covered for half an hour.
  const mins = (Date.parse(d.card.kickoff) - Date.now()) / 60_000;
  const startingSoon = d.card.state === 'pre' && mins < 5 && mins > -30;
  return d.card.state === 'in' || startingSoon ? 20_000 : 120_000;
};

/**
 * Plays an animation when a refresh shows a goal, kick-off or full time. Goals and full time draw over the page.
 * Kick-off moves parts of the header: while `spin` is set, the header also needs its pre-match parts.
 */
function useMoments() {
  const header = useRef<HTMLElement>(null);
  const stopOverlay = useRef<() => void>(undefined);
  const [spin, setSpin] = useState<'up' | 'sideways' | null>(null);

  useLayoutEffect(() => {
    if (!spin || !header.current) return;
    const marked = [...header.current.querySelectorAll<HTMLElement>('[data-k]')].map((el) => [el.dataset.k, el]);
    return playKickoff(Object.fromEntries(marked) as KickoffParts, spin === 'sideways', () => setSpin(null));
  }, [spin]);
  useEffect(() => () => stopOverlay.current?.(), []);

  /** Compares two refreshes and starts whatever animation they call for. */
  const onUpdate = (before: MatchCenterResponse, after: MatchCenterResponse) => {
    const moment = document.hidden ? null : momentBetween(before, after);
    if (!moment) return;
    stopOverlay.current?.();
    if (moment.type === 'kickoff') setSpin(moment.sideways ? 'sideways' : 'up');
    else stopOverlay.current = playOverlay(moment);
  };
  return { header, spin, onUpdate };
}

export function MatchCenter(props: { eventId: string; leagueSlug: string; onBack?: () => void }) {
  const path = `/match/${props.leagueSlug}/${props.eventId}`;
  const { header, spin, onUpdate } = useMoments();
  const { data, setData, error } = usePolling<MatchCenterResponse>(path, interval, onUpdate);
  // null = not picked yet: before kickoff open on Preview, or Lineup once it's announced;
  // after full time open on Community Ratings when it's switched on.
  const [picked, setTab] = useState<Tab | null>(null);
  // Inline in the feed (phone or desktop): Reddit forbids scrolling here, so show a fixed,
  // non-scrolling view plus an "open full match centre" button. The expanded view scrolls normally.
  const compact = useInline();

  // Have the big crests ready before full time.
  const live = data?.card.state === 'in' && data.features.startEndAnimations;
  const crestIds = live ? `${data.card.home.id},${data.card.away.id}` : '';
  useEffect(() => {
    if (crestIds) crestIds.split(',').forEach(loadCrest);
  }, [crestIds]);

  if (!data) return <Notice>{error ?? 'Loading match…'}</Notice>;
  const { card } = data;
  const tabs = tabsFor(data);
  // Before kick-off: the lineups once they're announced (match thread time), otherwise the preview.
  const preTab: Tab = data.lineups.length >= 2 ? 'Lineup' : 'Preview';
  const fallback: Tab = card.state === 'pre' ? preTab : tabs[0] === 'Ratings' ? 'Ratings' : 'Summary';
  const tab: Tab = picked && tabs.includes(picked) ? picked : fallback;

  return (
    // Inline in the feed: fixed layout, no scrolling. In the expanded view the whole
    // match centre scrolls as one page with the tab bar pinned, so tabs get the full height.
    <div className={`h-full ${compact ? 'flex flex-col' : 'overflow-y-auto'}`}>
      {/* Score header */}
      <header ref={header} className="relative overflow-hidden px-3 py-1.5 text-white">
        <BannerBackdrop home={card.home} away={card.away} />
        <div className="relative mb-1 flex items-center justify-between text-[11px] opacity-90">
          {props.onBack ? (
            <button onClick={props.onBack} className="rounded px-1 font-semibold hover:bg-white/10">
              ‹ Scoreboard
            </button>
          ) : (
            <span />
          )}
          <span className="truncate">
            {card.competition} · {fmtDate(card.kickoff)}
          </span>
        </div>
        <div className="relative flex items-center justify-between gap-2 [text-shadow:0_1px_3px_rgba(0,0,0,.7)]">
          <TeamCol team={card.home} />
          {card.state === 'pre' ? (
            <KickoffInfo kickoff={card.kickoff} venue={data.venue} />
          ) : (
            <div className="relative">
              <ScoreOrTime card={card} big />
              {spin && (
                <div data-k="info" className="absolute left-1/2 top-1/2 w-32 -translate-x-1/2 -translate-y-1/2">
                  <KickoffInfo kickoff={card.kickoff} venue={data.venue} />
                </div>
              )}
            </div>
          )}
          <TeamCol team={card.away} />
        </div>
        {card.state === 'pre' && <Countdown kickoff={card.kickoff} />}
        {card.state !== 'pre' && (
          <div className="relative">
            {spin && (
              <div className="absolute inset-x-0 top-0">
                <CountdownBar secs={3} />
              </div>
            )}
            <div data-k="row">
              {data.venue && (
                <p className="pt-1 text-center text-[11px] opacity-80 [text-shadow:0_1px_3px_rgba(0,0,0,.7)]">
                  {data.venue}
                </p>
              )}
            </div>
          </div>
        )}
        {/* Skipped on the pre-match post itself while its only link would be to itself. */}
        {(card.state !== 'pre' || props.onBack || card.threads.match) && (
          <div className="relative">
            <ThreadLinks threads={card.threads} />
          </div>
        )}
      </header>

      {card.state === 'pre' && (
        <PreMatchBar data={data} path={path} onChange={(p) => setData({ ...data, ...p })} />
      )}
      {card.state !== 'pre' && data.prediction.home + data.prediction.draw + data.prediction.away > 0 && (
        <div className="border-b border-gray-200 px-3 py-2 dark:border-white/10">
          <PredictionResult p={data.prediction} />
          <p className="text-right">
            <VoteCount p={data.prediction} />
          </p>
        </div>
      )}

      {/* Tabs */}
      <nav
        className={`flex shrink-0 border-b border-gray-200 text-xs dark:border-white/10 ${
          // Inline: tabs wrap instead of scrolling sideways. Expanded: one scrollable row.
          compact ? 'flex-wrap' : 'sticky top-0 z-10 overflow-x-auto bg-white [scrollbar-width:none] dark:bg-[#0e1113]'
        }`}
      >
        {tabs.map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`flex-1 whitespace-nowrap font-semibold ${compact ? 'px-1 py-1' : 'px-3 py-2'} ${
              tab === t ? 'border-b-2 border-lfc text-lfc' : 'text-gray-500 dark:text-gray-400'
            }`}
          >
            {t}
          </button>
        ))}
      </nav>
      <main className={`flex-1 p-3 text-sm ${compact ? 'min-h-0 overflow-hidden pt-2' : ''}`}>
        {tab === 'Preview' && <PreviewTab data={data} compact={compact} />}
        {tab === 'Summary' && <FeedList items={data.summary} empty="No key moments yet." />}
        {tab === 'Feed' && <PagedFeed items={data.feed} />}
        {tab === 'Stats' && <StatsTab data={data} />}
        {tab === 'Lineup' && <LineupTab lineups={data.lineups} />}
        {tab === 'Last 5' && <FormTab data={data} liverpoolOnly={compact} />}
        {tab === 'Tables' && <TablesTab data={data} />}
        {tab === 'Ratings' && data.ratings && (
          <RatingsTab
            ratings={data.ratings}
            loggedIn={data.loggedIn}
            path={path}
            compact={compact}
            onChange={(ratings) => setData({ ...data, ratings })}
          />
        )}
      </main>
      {compact && (
        <button
          onClick={(e) => openExpanded(e, props.onBack && card)}
          className="shrink-0 border-t border-gray-200 py-2 text-xs font-bold text-lfc dark:border-white/10"
        >
          Open full match centre ⤢
        </button>
      )}
    </div>
  );
}

/** Crest + name stacked, for the header. Liverpool's crest is shown in white, as on matchday graphics. */
function TeamCol({ team }: { team: MatchCenterResponse['card']['home'] }) {
  const tint = isLiverpool(team.id) ? '[&_img]:brightness-0 [&_img]:invert' : '';
  return (
    <div className="flex w-24 flex-col items-center gap-1 text-center">
      <span className={`drop-shadow-[0_3px_6px_rgba(0,0,0,.6)] ${tint}`}>
        <TeamBadge team={team} size="xl" />
      </span>
      <span className="line-clamp-2 w-full break-words text-xs font-bold leading-tight">{team.name}</span>
    </div>
  );
}

/** Buttons to the app's Reddit threads for this match. */
function ThreadLinks({ threads }: { threads: MatchCenterResponse['card']['threads'] }) {
  const links = [
    ['Pre-match', threads.pre],
    ['Match thread', threads.match],
    ['Post-match', threads.post],
  ].filter((l): l is [string, string] => Boolean(l[1]));
  if (!links.length) return null;
  return (
    <div className="mt-1 flex justify-center gap-2">
      {links.map(([label, url]) => (
        <button
          key={label}
          onClick={() => navigateTo(url)}
          className="rounded-full bg-white/15 px-3 py-1 text-[11px] font-semibold hover:bg-white/25"
        >
          {label} ›
        </button>
      ))}
    </div>
  );
}

/**
 * Pre-match strip: Remind Me plus either the Home/Draw/Away poll or, when the
 * score predictor is on, an exact-score picker. Both lock 5 min before KO.
 */
function PreMatchBar(props: {
  data: MatchCenterResponse;
  path: string;
  onChange: (p: Partial<MatchCenterResponse>) => void;
}) {
  const { prediction: p, card, loggedIn, reminded } = props.data;
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  /** Runs an API action, showing errors inline. */
  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const voteFor = (choice: PredictionChoice) =>
    act(async () => {
      props.onChange({ prediction: await apiFetch<Prediction>(`${props.path}/predict`, { choice }) });
    });
  const submitPick = (pick: string) =>
    act(async () => {
      const r = await apiFetch<{ pick: ScorePick; prediction: Prediction }>(`${props.path}/pick`, { pick });
      props.onChange({ pick: r.pick, prediction: r.prediction });
    });
  const toggleRemind = () =>
    act(async () => {
      const r = await apiFetch<{ reminded: boolean }>(`${props.path}/remind`, {});
      props.onChange({ reminded: r.reminded });
    });

  const scoreMode = Boolean(props.data.features?.predictor && props.data.pick);
  const myPick = props.data.pick?.mine ?? null;
  const showResult = scoreMode ? myPick !== null || p.locked : p.myVote !== null || p.locked;
  return (
    <div className="space-y-2 border-b border-gray-200 px-3 py-2 dark:border-white/10">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span>
          <span className="font-bold">{scoreMode ? 'Predict the score' : 'Who wins?'}</span>{' '}
          {/* Once you've voted, the vote count needs this room on phones. */}
          <span className={`text-[11px] text-gray-500 ${showResult && !p.locked ? 'hidden sm:inline' : ''}`}>
            {p.locked ? 'Closed' : scoreMode ? 'Exact = 3 pts · result = 1' : 'Closes 5 min before kick-off'}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          <button
            disabled={busy || !loggedIn}
            onClick={() => void toggleRemind()}
            className={`rounded-full px-3 py-1 text-xs font-semibold disabled:opacity-50 ${
              reminded ? 'bg-lfc text-white' : 'border border-gray-300 dark:border-white/20'
            }`}
          >
            {reminded ? '🔔 Reminder set' : '🔔 Remind me'}
          </button>
          {showResult && <VoteCount p={p} />}
        </span>
      </div>
      {scoreMode && myPick && (
        <p className="text-xs">
          Your prediction:{' '}
          <span className="font-bold">
            {card.home.abbr} {myPick.replace('-', '–')} {card.away.abbr}
          </span>
        </p>
      )}
      {showResult ? (
        <PredictionResult p={p} />
      ) : scoreMode ? (
        <ScorePicker
          home={card.home.abbr}
          away={card.away.abbr}
          disabled={busy || !loggedIn}
          onSubmit={(pick) => void submitPick(pick)}
        />
      ) : (
        <div className="grid grid-cols-3 gap-2">
          {(['home', 'draw', 'away'] as const).map((c) => (
            <button
              key={c}
              disabled={busy || !loggedIn}
              onClick={() => void voteFor(c)}
              className="rounded-lg border border-gray-300 py-1.5 text-xs font-semibold hover:border-lfc hover:text-lfc disabled:opacity-50 dark:border-white/20"
            >
              {c === 'home' ? card.home.abbr : c === 'away' ? card.away.abbr : 'Draw'}
            </button>
          ))}
        </div>
      )}
      {(!loggedIn || msg) && (
        <p className={`text-[11px] ${msg ? 'text-amber-600' : 'text-gray-500'}`}>
          {msg ?? 'Log in to vote or get reminders'}
        </p>
      )}
    </div>
  );
}

/** Two 0–9 steppers and a Predict button for the exact-score predictor. */
function ScorePicker(props: { home: string; away: string; disabled: boolean; onSubmit: (pick: string) => void }) {
  const [h, setH] = useState(1);
  const [a, setA] = useState(0);
  /** One side's −/number/+ stepper. */
  const stepper = (label: string, n: number, set: (n: number) => void) => (
    <span className="flex items-center gap-1">
      <span className="text-xs font-bold">{label}</span>
      <button
        aria-label={`${label} minus one`}
        disabled={props.disabled || n === 0}
        onClick={() => set(n - 1)}
        className="h-7 w-7 rounded-md border border-gray-300 font-bold disabled:opacity-40 dark:border-white/20"
      >
        −
      </button>
      <span className="w-4 text-center text-base font-bold tabular-nums">{n}</span>
      <button
        aria-label={`${label} plus one`}
        disabled={props.disabled || n === 9}
        onClick={() => set(n + 1)}
        className="h-7 w-7 rounded-md border border-gray-300 font-bold disabled:opacity-40 dark:border-white/20"
      >
        +
      </button>
    </span>
  );
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-2">
        {stepper(props.home, h, setH)}
        <span className="text-gray-400">–</span>
        {stepper(props.away, a, setA)}
      </div>
      <button
        disabled={props.disabled}
        onClick={() => props.onSubmit(`${h}-${a}`)}
        className="rounded-lg bg-lfc px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50"
      >
        Predict
      </button>
    </div>
  );
}

/** Header centre before kickoff, where the score goes later: local kickoff time and the ground. */
function KickoffInfo({ kickoff, venue }: { kickoff: string; venue: string }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col items-center text-center">
      <span className="text-[10px] font-bold uppercase tracking-wider opacity-80">Kick-off</span>
      <span className="text-2xl font-extrabold leading-7 tabular-nums">{fmtTime(kickoff)}</span>
      {venue && <span className="line-clamp-2 text-[11px] leading-tight opacity-80">{venue}</span>}
    </div>
  );
}

/** Full-width days / hours / mins / secs countdown, ticking in the browser between data refreshes. */
function Countdown({ kickoff }: { kickoff: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const secs = Math.ceil((new Date(kickoff).getTime() - now) / 1000);
  if (secs <= 0) {
    return <p className="relative mt-1.5 rounded-lg bg-lfc py-3 text-center text-sm font-bold">Kick-off any moment</p>;
  }
  return <CountdownBar secs={secs} />;
}

/** The countdown's four red boxes. At kick-off this is the bar that spins into the score (anim/play.ts). */
function CountdownBar({ secs }: { secs: number }) {
  const units: [number, string][] = [
    [Math.floor(secs / 86_400), 'days'],
    [Math.floor((secs % 86_400) / 3600), 'hours'],
    [Math.floor((secs % 3600) / 60), 'mins'],
    [secs % 60, 'secs'],
  ];
  return (
    <div
      data-k="bar"
      role="timer"
      aria-label="Time to kick-off"
      className="relative mx-auto mt-1.5 grid grid-cols-4 gap-1.5"
    >
      {units.map(([n, label]) => (
        <span key={label} className="flex flex-col items-center rounded-lg bg-lfc/90 py-1 shadow-md">
          <span className="text-xl font-extrabold leading-6 tabular-nums">{String(n).padStart(2, '0')}</span>
          <span className="text-[9px] font-semibold uppercase leading-3 tracking-wider opacity-90">{label}</span>
        </span>
      ))}
    </div>
  );
}

/** "359 votes" label for the community's pick. */
function VoteCount({ p }: { p: Prediction }) {
  return <span className="text-[10px] text-gray-500">{p.home + p.draw + p.away} votes</span>;
}

/** Percentage bars for the community's pick. */
function PredictionResult({ p }: { p: Prediction }) {
  const total = p.home + p.draw + p.away || 1;
  const rows: [PredictionChoice, string, number][] = [
    ['home', 'Home win', p.home],
    ['draw', 'Draw', p.draw],
    ['away', 'Away win', p.away],
  ];
  return (
    <div className="space-y-1">
      {rows.map(([key, label, n]) => {
        const pct = Math.round((n / total) * 100);
        return (
          <div key={key} className="flex items-center gap-2 text-[11px]">
            <span className={`w-16 ${p.myVote === key ? 'font-bold text-lfc' : ''}`}>{label}</span>
            <div className="h-2 flex-1 overflow-hidden rounded bg-gray-200 dark:bg-white/10">
              <div className="h-full bg-lfc" style={{ width: `${pct}%` }} />
            </div>
            <span className="w-9 text-right tabular-nums">{pct}%</span>
          </div>
        );
      })}
    </div>
  );
}

/** Timeline list used by Summary and Match Feed. */
function FeedList({ items, empty }: { items: FeedItem[]; empty: string }) {
  if (!items.length) return <Notice>{empty}</Notice>;
  return (
    <ul className="space-y-2">
      {items.map((f, i) => (
        <li
          key={i}
          className={`flex gap-2 ${f.kind === 'marker' ? 'justify-center text-xs font-semibold text-gray-500' : ''}`}
        >
          {f.kind !== 'marker' && <span className="w-10 shrink-0 text-right text-xs font-bold tabular-nums text-gray-500">{f.minute}</span>}
          <span className="shrink-0">{KIND_ICON[f.kind] ?? '•'}</span>
          <span className={f.kind === 'goal' || f.kind === 'penalty' || f.kind === 'own-goal' ? 'font-semibold' : ''}>
            {f.text}
          </span>
        </li>
      ))}
    </ul>
  );
}

const PAGE = 15;

/** Match Feed with simple pagination (newest first). */
function PagedFeed({ items }: { items: FeedItem[] }) {
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(items.length / PAGE));
  const current = Math.min(page, pages - 1);
  return (
    <div>
      <FeedList items={items.slice(current * PAGE, current * PAGE + PAGE)} empty="Commentary starts at kick-off." />
      {pages > 1 && (
        <div className="mt-3 flex items-center justify-center gap-3 text-xs">
          <button disabled={current === 0} onClick={() => setPage(current - 1)} className="font-semibold disabled:opacity-30">
            ‹ Newer
          </button>
          <span className="text-gray-500">
            {current + 1} / {pages}
          </span>
          <button disabled={current >= pages - 1} onClick={() => setPage(current + 1)} className="font-semibold disabled:opacity-30">
            Older ›
          </button>
        </div>
      )}
    </div>
  );
}

/** Possession bar + side-by-side stat rows. */
function StatsTab({ data }: { data: MatchCenterResponse }) {
  const { card, possession, stats } = data;
  if (!stats.length) return <Notice>Stats appear once the match starts.</Notice>;
  return (
    <div className="space-y-3">
      {possession && (
        <div>
          <div className="mb-1 flex justify-between text-xs font-semibold">
            <span>{possession.home}%</span>
            <span className="text-gray-500">Possession</span>
            <span>{possession.away}%</span>
          </div>
          <div className="flex h-2.5 overflow-hidden rounded-full">
            <div style={{ width: `${possession.home}%`, backgroundColor: `#${card.home.color}` }} />
            <div style={{ width: `${possession.away}%`, backgroundColor: `#${card.away.color}` }} />
          </div>
        </div>
      )}
      <div className="flex justify-between px-1 text-[11px] font-bold">
        <span className="flex items-center gap-1">
          <TeamBadge team={card.home} size="sm" /> {card.home.abbr}
        </span>
        <span className="flex items-center gap-1">
          {card.away.abbr} <TeamBadge team={card.away} size="sm" />
        </span>
      </div>
      <table className="w-full text-xs">
        <tbody>
          {stats.map((s) => (
            <tr key={s.label} className="border-b border-gray-100 dark:border-white/5">
              <td className="py-1.5 text-left font-semibold tabular-nums">{s.home}</td>
              <td className="py-1.5 text-center text-gray-500">{s.label}</td>
              <td className="py-1.5 text-right font-semibold tabular-nums">{s.away}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Both XIs on one pitch (home bottom, away top) plus bench lists.
 */
function LineupTab({ lineups }: { lineups: Lineup[] }) {
  const [home, away] = lineups;
  if (!home || !away) return <Notice>Lineups are usually announced about an hour before kick-off.</Notice>;
  const homeRows = formationRows(home.formation, home.starters);
  // Away team attacks downward: its GK row sits at the top and its left is the viewer's right.
  const awayRows = formationRows(away.formation, away.starters, true);
  return (
    <div className="space-y-3">
      <div className="relative overflow-hidden rounded-xl bg-gradient-to-b from-green-700 to-green-800 px-1 py-2">
        {/* pitch markings */}
        <div className="pointer-events-none absolute inset-2 rounded border border-white/30" />
        <div className="pointer-events-none absolute inset-x-2 top-1/2 border-t border-white/30" />
        <div className="pointer-events-none absolute left-1/2 top-1/2 h-16 w-16 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/30" />
        <TeamLabel lineup={away} />
        {awayRows.map((row, i) => (
          <PitchRow key={`a${i}`} players={row} color={away.color} />
        ))}
        <div className="h-4" />
        {[...homeRows].reverse().map((row, i) => (
          <PitchRow key={`h${i}`} players={row} color={home.color} />
        ))}
        <TeamLabel lineup={home} />
      </div>
      {[home, away].map((l) => (
        <p key={l.team} className="text-xs">
          <span className="font-bold">{l.team} bench: </span>
          <span className="text-gray-600 dark:text-gray-300">{l.subs.map((s) => `${s.jersey} ${s.name}`).join(', ') || '-'}</span>
        </p>
      ))}
    </div>
  );
}

/** "Liverpool · 4-2-3-1" caption on the pitch. */
function TeamLabel({ lineup }: { lineup: Lineup }) {
  return (
    <p className="relative py-1 text-center text-[11px] font-bold text-white">
      {lineup.team} · {lineup.formation || '?'}
    </p>
  );
}

/** One formation line of shirt-number dots with surnames. */
function PitchRow({ players, color }: { players: Lineup['starters']; color: string }) {
  return (
    <div className="relative flex justify-around py-1.5">
      {players.map((p) => (
        <div key={`${p.jersey}${p.name}`} className="flex w-14 flex-col items-center">
          <span
            className={`flex h-7 w-7 items-center justify-center rounded-full border-2 border-white text-[11px] font-bold shadow ${
              isLightColor(color) ? 'text-gray-900' : 'text-white'
            }`}
            style={{ backgroundColor: `#${color}` }}
          >
            {p.jersey}
          </span>
          <span className="mt-0.5 max-w-full truncate text-[10px] font-semibold text-white">
            {p.subbedOut ? '↓ ' : ''}
            {p.name.split(' ').slice(-1)[0]}
          </span>
        </div>
      ))}
    </div>
  );
}

const RESULT_STYLE: Record<string, string> = {
  W: 'bg-green-600',
  D: 'bg-gray-500',
  L: 'bg-red-600',
};

/**
 * Pre-match comparison: home on the left, away on the right, as in the header. Rows we have
 * no data for (e.g. league position against a side from another division) are left out, and
 * the inline view drops two more so the rest fits without scrolling.
 */
function PreviewTab({ data, compact }: { data: MatchCenterResponse; compact: boolean }) {
  const { card, form, table, h2h } = data;
  /** Everything the comparison needs for one side. */
  const sideOf = (team: MatchCenterResponse['card']['home']) => {
    const games = form.find((f) => /liverpool/i.test(f.team) === isLiverpool(team.id))?.games ?? [];
    return { games, totals: formTotals(games), row: table?.rows.find((r) => r.teamId === team.id) };
  };
  const home = sideOf(card.home);
  const away = sideOf(card.away);

  // [label, home, away, lower number is better]
  const rows: [string, number, number, boolean][] = [];
  if (home.row && away.row) {
    rows.push(['League position', home.row.rank, away.row.rank, true]);
    if (!compact) rows.push(['League points', home.row.points, away.row.points, false]);
  }
  if (home.totals && away.totals) {
    rows.push(['Goals scored (last 5)', home.totals.scored, away.totals.scored, false]);
    rows.push(['Goals conceded (last 5)', home.totals.conceded, away.totals.conceded, true]);
    if (!compact) rows.push(['Clean sheets (last 5)', home.totals.cleanSheets, away.totals.cleanSheets, false]);
  }
  const meetings = h2h.map(lfcResult);
  const tally = (r: string) => meetings.filter((x) => x === r).length;
  if (!rows.length && !meetings.length) return <Notice>No stats for this match yet.</Notice>;

  /** Oldest-to-newest W/D/L squares, so the latest result is on the right. */
  const chips = (games: FormGame[]) => (
    <span className="flex gap-0.5">
      {[...games].reverse().map((g, i) => (
        <span
          key={i}
          className={`h-4 w-4 rounded-sm text-center text-[10px] font-bold leading-4 text-white ${RESULT_STYLE[g.result] ?? 'bg-gray-400'}`}
        >
          {g.result}
        </span>
      ))}
    </span>
  );
  /** One side's number, red when it's the better of the two. */
  const value = (n: number, other: number, lowWins: boolean, align: string) => (
    <span className={`w-12 text-sm font-bold tabular-nums ${align} ${(lowWins ? n < other : n > other) ? 'text-lfc' : ''}`}>
      {n}
    </span>
  );
  return (
    <div className="divide-y divide-gray-100 text-xs dark:divide-white/5">
      {(home.games.length > 0 || away.games.length > 0) && (
        <div className="flex items-center justify-between pb-1">
          {chips(home.games)}
          <span className="text-gray-500">Last 5 games</span>
          {chips(away.games)}
        </div>
      )}
      {rows.map(([label, h, a, lowWins]) => (
        <div key={label} className="flex items-center justify-between py-0.5">
          {value(h, a, lowWins, 'text-left')}
          <span className="text-gray-500">{label}</span>
          {value(a, h, lowWins, 'text-right')}
        </div>
      ))}
      {meetings.length > 0 && (
        <p className="pt-1 text-center">
          <span className="text-gray-500">Last {meetings.length} meetings: </span>
          <span className="font-bold">
            Liverpool {tally('W')}W · {tally('D')}D · {tally('L')}L
          </span>
        </p>
      )}
    </div>
  );
}

/** Last five results for each side (or just Liverpool's, in the compact phone view), with opponent crests. */
function FormTab({ data, liverpoolOnly = false }: { data: MatchCenterResponse; liverpoolOnly?: boolean }) {
  if (!data.form.length) return <Notice>No recent form available.</Notice>;
  const lfc = data.form.filter((t) => /liverpool/i.test(t.team));
  const teams = liverpoolOnly && lfc.length ? lfc : data.form;
  return (
    <div className="space-y-4">
      {teams.map((t) => (
        <section key={t.team}>
          <h3 className="mb-1.5 flex items-center gap-2 text-xs font-bold">
            {t.team}
            <span className="flex gap-0.5">
              {t.games.map((g, i) => (
                <span key={i} className={`h-4 w-4 rounded-sm text-center text-[10px] leading-4 text-white ${RESULT_STYLE[g.result] ?? 'bg-gray-400'}`}>
                  {g.result}
                </span>
              ))}
            </span>
          </h3>
          <ul className="space-y-1">
            {t.games.map((g, i) => (
              <li key={i} className="flex items-center gap-2 text-xs">
                <span className={`h-5 w-5 shrink-0 rounded text-center text-[10px] font-bold leading-5 text-white ${RESULT_STYLE[g.result] ?? 'bg-gray-400'}`}>
                  {g.result}
                </span>
                <span className="w-6 text-gray-500">{g.atVs}</span>
                <TeamBadge team={{ id: g.opponentId, abbr: g.opponent.slice(0, 3).toUpperCase(), color: '6b7280' }} size="sm" />
                <span className="flex-1 truncate">{g.opponent}</span>
                <span className="font-semibold tabular-nums">{g.score}</span>
                <span className="w-14 text-right text-[10px] text-gray-500">{fmtDate(g.date)}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {!liverpoolOnly && <HeadToHead games={data.h2h} />}
    </div>
  );
}

/** W / D / L for Liverpool in one past meeting. */
function lfcResult(g: HeadToHeadGame): 'W' | 'D' | 'L' {
  const [us, them] = isLiverpool(g.home.id) ? [g.home.score, g.away.score] : [g.away.score, g.home.score];
  return Number(us) > Number(them) ? 'W' : Number(us) < Number(them) ? 'L' : 'D';
}

/** Last meetings between the two sides, with a W/D/L tally from Liverpool's side. */
function HeadToHead({ games }: { games: HeadToHeadGame[] }) {
  if (!games.length) return null;
  const results = games.map(lfcResult);
  const tally = (r: string) => results.filter((x) => x === r).length;
  /** Crest + name for one side of a meeting. */
  const side = (t: HeadToHeadGame['home'], alignRight: boolean) => (
    <span className={`flex min-w-0 flex-1 items-center gap-1.5 ${alignRight ? 'flex-row-reverse text-right' : ''}`}>
      <TeamBadge team={{ id: t.id, abbr: t.name.slice(0, 3).toUpperCase(), color: '6b7280' }} size="sm" />
      <span className={`truncate ${isLiverpool(t.id) ? 'font-bold' : ''}`}>{t.name}</span>
    </span>
  );
  return (
    <section>
      <h3 className="mb-1.5 flex items-center justify-between text-xs font-bold">
        <span>Head-to-head · last {games.length}</span>
        <span className="text-[11px] font-semibold text-gray-500">
          LFC {tally('W')}W · {tally('D')}D · {tally('L')}L
        </span>
      </h3>
      <ul className="space-y-1.5">
        {games.map((g, i) => (
          <li key={i} className="text-xs">
            <div className="flex items-center gap-2">
              <span className={`h-5 w-5 shrink-0 rounded text-center text-[10px] font-bold leading-5 text-white ${RESULT_STYLE[results[i]!]}`}>
                {results[i]}
              </span>
              {side(g.home, false)}
              <span className="shrink-0 font-semibold tabular-nums">
                {g.home.score}–{g.away.score}
              </span>
              {side(g.away, true)}
            </div>
            <p className="ml-7 text-[10px] text-gray-500">
              {g.competition}
              {g.neutral ? ' · neutral' : ''} ·{' '}
              {new Date(g.date).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** League table (both teams highlighted) and, when switched on, the season predictor league. */
function TablesTab({ data }: { data: MatchCenterResponse }) {
  const ids = new Set([data.card.home.id, data.card.away.id]);
  return (
    <div className="space-y-5">
      {data.features?.table && <LeagueTableView table={data.table} highlight={ids} />}
      {data.features?.predictor && data.league && <PredictorLeagueView league={data.league} pick={data.pick} />}
    </div>
  );
}

/** Compact league table: position, team, played, goal difference, points. */
function LeagueTableView({ table, highlight }: { table: LeagueTable | null; highlight: Set<string> }) {
  if (!table) return <Notice>No table for this competition yet.</Notice>;
  return (
    <section>
      <h3 className="mb-1.5 text-xs font-bold">{table.title}</h3>
      <table className="w-full text-xs">
        <thead>
          <tr className="text-[10px] text-gray-500">
            <th className="w-6 py-1 text-left">#</th>
            <th className="py-1 text-left">Team</th>
            <th className="w-7 py-1 text-right">P</th>
            <th className="w-9 py-1 text-right">GD</th>
            <th className="w-8 py-1 text-right">Pts</th>
          </tr>
        </thead>
        <tbody>
          {table.rows.map((r) => (
            <tr
              key={r.teamId || r.team}
              className={`border-t border-gray-100 dark:border-white/5 ${highlight.has(r.teamId) ? 'bg-lfc/10 font-bold' : ''}`}
            >
              <td className="py-1 tabular-nums text-gray-500">{r.rank}</td>
              <td className="py-1">
                <span className="flex items-center gap-1.5">
                  <TeamBadge team={{ id: r.teamId, abbr: r.team.slice(0, 3).toUpperCase(), color: '6b7280' }} size="sm" />
                  <span className="truncate">{r.team}</span>
                </span>
              </td>
              <td className="py-1 text-right tabular-nums">{r.played}</td>
              <td className="py-1 text-right tabular-nums">{r.gd}</td>
              <td className="py-1 text-right font-semibold tabular-nums">{r.points}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** Season predictor league: top 10 plus the viewer's own rank and this match's pick. */
function PredictorLeagueView({ league, pick }: { league: PredictorLeague; pick: ScorePick | null }) {
  return (
    <section>
      <h3 className="mb-0.5 text-xs font-bold">Predictor league {league.season}</h3>
      <p className="mb-1.5 text-[11px] text-gray-500">Exact score = 3 pts · right result = 1 pt</p>
      {pick?.mine && (
        <p className="mb-1.5 text-xs">
          Your pick for this match: <span className="font-bold">{pick.mine.replace('-', '–')}</span>
          {pick.points !== null && <span className="font-bold text-lfc"> · +{pick.points} pts</span>}
        </p>
      )}
      {league.top.length ? (
        <ol className="space-y-0.5 text-xs">
          {league.top.map((r, i) => (
            <li key={r.name} className="flex justify-between border-t border-gray-100 py-1 dark:border-white/5">
              <span>
                <span className="inline-block w-6 tabular-nums text-gray-500">{i + 1}</span>u/{r.name}
              </span>
              <span className="font-semibold tabular-nums">{r.points}</span>
            </li>
          ))}
        </ol>
      ) : (
        <Notice>No points yet. Predict a score before kick-off to get on the table.</Notice>
      )}
      {league.me && (
        <p className="mt-1.5 text-[11px] text-gray-500">
          You: #{league.me.rank} with {league.me.points} pts
        </p>
      )}
    </section>
  );
}

/**
 * Community Ratings: fans rate Liverpool's players 1–10 after full time.
 * Shows the rating form until the viewer has rated, then the community averages
 * and the fans' Man of the Match.
 */
function RatingsTab(props: {
  ratings: CommunityRatings;
  loggedIn: boolean;
  path: string;
  compact: boolean;
  onChange: (r: CommunityRatings) => void;
}) {
  const { ratings: r } = props;
  const [draft, setDraft] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const motm = r.players.find((p) => p.jersey === r.motm);
  const canRate = r.open && props.loggedIn && !r.mine;

  /** Sends the viewer's ratings; the server keeps the first submission only. */
  const submit = async () => {
    setBusy(true);
    setMsg(null);
    try {
      props.onChange(await apiFetch<CommunityRatings>(`${props.path}/rate`, { ratings: draft }));
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const header = (
    <div className="mb-2">
      <h3 className="text-xs font-bold">Community Ratings</h3>
      <p className="text-[11px] text-gray-500">
        Rated by fans in this community, not by pundits or stats sites. {r.voters} fan{r.voters === 1 ? '' : 's'}{' '}
        rated so far.
      </p>
    </div>
  );
  const motmCard = motm && (
    <div className="mb-3 flex items-center justify-between rounded-lg bg-lfc/10 px-3 py-2">
      <span className="text-xs">
        <span className="block text-[10px] font-bold uppercase tracking-wider text-lfc">Fans&apos; Man of the Match</span>
        <span className="font-bold">{motm.name}</span>
      </span>
      <span className="text-lg font-bold tabular-nums text-lfc">{motm.avg?.toFixed(1)}</span>
    </div>
  );

  if (!r.players.length) {
    return <Notice>Lineups aren&apos;t available for this match, so there&apos;s nothing to rate.</Notice>;
  }

  // Phone, inline: not enough room for the form, so show the headline and send them to the full view.
  if (props.compact) {
    const top = [...r.players]
      .filter((p) => p.avg !== null)
      .sort((a, b) => (b.avg ?? 0) - (a.avg ?? 0))
      .slice(0, 3);
    return (
      <div>
        {header}
        {motmCard}
        {top.map((p) => (
          <RatingRow key={p.jersey} name={p.name} avg={p.avg} votes={p.votes} mine={r.mine?.[p.jersey]} />
        ))}
        {canRate && (
          <p className="mt-2 text-xs font-semibold">Tap &quot;Open full match centre&quot; below to rate the players.</p>
        )}
      </div>
    );
  }

  if (canRate) {
    const rated = Object.keys(draft).length;
    return (
      <div>
        {header}
        <p className="mb-2 text-xs">
          Give each player a score from 1 (awful) to 10 (world class). Skip anyone you didn&apos;t see. You can only
          submit once.
        </p>
        <ul className="space-y-1.5">
          {r.players.map((p) => (
            <li key={p.jersey} className="flex items-center justify-between gap-2 text-xs">
              <span className="min-w-0 truncate">
                <span className="mr-1 inline-block w-5 text-right tabular-nums text-gray-500">{p.jersey}</span>
                <span className="font-semibold">{p.name}</span>
                <span className="ml-1 text-[10px] text-gray-500">{plainPosition(p.position)}</span>
              </span>
              <select
                aria-label={`Rating for ${p.name}`}
                value={draft[p.jersey] ?? ''}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setDraft((d) => {
                    const next = { ...d };
                    if (v) next[p.jersey] = v;
                    else delete next[p.jersey];
                    return next;
                  });
                }}
                className="rounded-md border border-gray-300 bg-transparent px-2 py-1 text-xs dark:border-white/20"
              >
                <option value="">–</option>
                {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </li>
          ))}
        </ul>
        <button
          disabled={busy || rated === 0}
          onClick={() => void submit()}
          className="mt-3 w-full rounded-lg bg-lfc py-2 text-xs font-bold text-white disabled:opacity-50"
        >
          {rated ? `Submit ${rated} rating${rated === 1 ? '' : 's'}` : 'Pick at least one rating'}
        </button>
        {msg && <p className="mt-1 text-[11px] text-amber-600">{msg}</p>}
      </div>
    );
  }

  return (
    <div>
      {header}
      {!props.loggedIn && r.open && <p className="mb-2 text-xs">Log in to add your ratings.</p>}
      {!r.open && !r.voters && <Notice>Ratings open at full time.</Notice>}
      {motmCard}
      <div className="space-y-1">
        {[...r.players]
          .sort((a, b) => (b.avg ?? -1) - (a.avg ?? -1))
          .map((p) => (
            <RatingRow key={p.jersey} name={p.name} avg={p.avg} votes={p.votes} mine={r.mine?.[p.jersey]} />
          ))}
      </div>
    </div>
  );
}

/** ESPN position code in plain terms: "CD-R" → "CB", "AM-L" → "AM", "G" → "GK". */
const plainPosition = (pos: string) =>
  pos.replace(/-[LR]$/, '').replace(/^G$/, 'GK').replace(/^CD$/, 'CB');

/** One player's community average as a bar, with the viewer's own score if they rated. */
function RatingRow(props: { name: string; avg: number | null; votes: number; mine: number | undefined }) {
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="w-28 truncate font-semibold">{props.name}</span>
      <div className="h-2 flex-1 overflow-hidden rounded bg-gray-200 dark:bg-white/10">
        <div className="h-full bg-lfc" style={{ width: `${((props.avg ?? 0) / 10) * 100}%` }} />
      </div>
      <span className="w-8 text-right font-bold tabular-nums">{props.avg?.toFixed(1) ?? '–'}</span>
      <span className="w-14 text-right text-[10px] text-gray-500">
        {props.mine ? `you: ${props.mine}` : `${props.votes} vote${props.votes === 1 ? '' : 's'}`}
      </span>
    </div>
  );
}
