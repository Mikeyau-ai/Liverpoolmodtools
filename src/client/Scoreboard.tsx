/** Scoreboard view: live/upcoming fixtures and recent results. */
import { useState } from 'react';
import { requestExpandedMode } from '@devvit/web/client';
import type { MatchCard, ScoreboardResponse } from '../shared/api.ts';
import { isInline, usePolling } from './lib.ts';
import { LivePill, MatchRow, Notice } from './ui.tsx';

/** Live: 20s refresh (as Global Scoreboard); otherwise every 5 minutes. */
const interval = (d: ScoreboardResponse | null) => (d?.anyLive ? 20_000 : 300_000);

export function Scoreboard({ onOpen }: { onOpen: (card: MatchCard) => void }) {
  const { data, error } = usePolling<ScoreboardResponse>('/scoreboard', interval);

  // Inline in the feed Reddit forbids scrolling, so show only the next few fixtures and latest
  // results with a button to the expanded view, which lists everything and scrolls normally.
  const [inline] = useState(isInline);

  if (!data) return <Notice>{error ?? 'Loading scores…'}</Notice>;
  const upcoming = inline ? data.upcoming.slice(0, 3) : data.upcoming;
  const results = inline ? data.results.slice(0, 2) : data.results;

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center justify-between bg-lfc px-4 py-3 text-white">
        <div>
          <h1 className="text-base font-extrabold tracking-tight">r/LiverpoolFC</h1>
          <p className="text-[11px] opacity-80">Fixtures · Results · Match centre</p>
        </div>
        {data.anyLive && <LivePill />}
      </header>
      <main className={`flex-1 space-y-4 p-3 ${inline ? 'min-h-0 overflow-hidden' : 'overflow-y-auto'}`}>
        {error && <p className="text-center text-[11px] text-amber-600">Couldn't refresh: {error}</p>}
        <Section title="Upcoming" cards={upcoming} onOpen={onOpen} empty="No fixtures scheduled." />
        <Section title="Results" cards={results} onOpen={onOpen} empty="No recent results." />
        {!inline && (
          <footer className="pb-2 text-center text-[10px] text-gray-400">
            <p className="font-bold tracking-[0.2em] text-lfc/70">YOU'LL NEVER WALK ALONE</p>
            <p>Data: ESPN · times shown in your time zone</p>
          </footer>
        )}
      </main>
      {inline && (
        <button
          onClick={(e) => requestExpandedMode(e.nativeEvent, 'default')}
          className="shrink-0 border-t border-gray-200 py-2 text-xs font-bold text-lfc dark:border-white/10"
        >
          Open full scoreboard ⤢
        </button>
      )}
    </div>
  );
}

/** Titled list of match rows. */
function Section(props: { title: string; cards: MatchCard[]; empty: string; onOpen: (c: MatchCard) => void }) {
  return (
    <section>
      <h2 className="mb-2 px-1 text-xs font-bold uppercase tracking-wide text-gray-500 dark:text-gray-400">
        {props.title}
      </h2>
      {props.cards.length === 0 ? (
        <p className="px-1 text-sm text-gray-500">{props.empty}</p>
      ) : (
        <div className="space-y-2">
          {props.cards.map((c) => (
            <MatchRow key={c.eventId} card={c} onOpen={() => props.onOpen(c)} />
          ))}
        </div>
      )}
    </section>
  );
}
