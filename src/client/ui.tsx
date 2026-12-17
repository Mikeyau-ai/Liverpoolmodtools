/** Small presentational pieces shared by the scoreboard and match centre. */
import { useEffect, useState, type ReactNode } from 'react';
import type { MatchCard, TeamLite } from '../shared/api.ts';
import { apiFetch, fmtDate, fmtTime } from './lib.ts';

/** Sizes for crests: sm (form list), md (scoreboard rows), lg / xl (match header). */
const CREST_DIM = {
  sm: 'w-5 h-5 text-[7px]',
  md: 'w-8 h-8 text-[10px]',
  lg: 'w-14 h-14 text-sm',
  xl: 'w-16 h-16 text-base',
};

/** One request per team per page view, shared by every badge showing that team. */
const crestCache = new Map<string, Promise<string | null>>();

/** Loads a crest data URI from /api/crest (null if ESPN has none). */
function loadCrest(id: string): Promise<string | null> {
  let p = crestCache.get(id);
  if (!p) {
    p = apiFetch<{ dataUri: string }>(`/crest/${id}`)
      .then((r) => r.dataUri)
      .catch(() => null);
    crestCache.set(id, p);
  }
  return p;
}

/**
 * Team crest. Tries the copy bundled with the app (public/crests, see
 * tools/fetch-crests.mjs), then our /api/crest proxy (needs Reddit to approve
 * a.espncdn.com), then a coloured abbreviation badge.
 */
export function TeamBadge({
  team,
  size = 'md',
}: {
  team: Pick<TeamLite, 'id' | 'abbr' | 'color'>;
  size?: keyof typeof CREST_DIM;
}) {
  // Both states remember which team they belong to, so a reused badge never shows a stale crest.
  const [bundleMissing, setBundleMissing] = useState<string | null>(null);
  const [proxied, setProxied] = useState<{ id: string; uri: string | null } | null>(null);
  const useProxy = Boolean(team.id) && bundleMissing === team.id;
  useEffect(() => {
    if (!useProxy) return;
    let live = true;
    void loadCrest(team.id).then((uri) => live && setProxied({ id: team.id, uri }));
    return () => {
      live = false;
    };
  }, [useProxy, team.id]);

  const dim = CREST_DIM[size];
  const img = (src: string, onError?: () => void) => (
    <img src={src} alt="" className={`${dim} shrink-0 object-contain`} onError={onError} />
  );
  if (team.id && !useProxy) return img(`crests/${team.id}.png`, () => setBundleMissing(team.id));
  if (useProxy && proxied?.id === team.id && proxied.uri) return img(proxied.uri);
  return (
    <span
      className={`${dim} shrink-0 rounded-full flex items-center justify-center font-bold text-white shadow-sm`}
      style={{ backgroundColor: `#${team.color}` }}
      aria-hidden
    >
      {team.abbr}
    </span>
  );
}

/** Pulsing "LIVE" pill. */
export function LivePill({ label = 'LIVE' }: { label?: string }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-lfc px-2 py-0.5 text-[10px] font-bold text-white">
      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" />
      {label}
    </span>
  );
}

/** Centre column of a card: score when started, kickoff time before. data-k marks what moves at kick-off (anim/play.ts). */
export function ScoreOrTime({ card, big = false }: { card: MatchCard; big?: boolean }) {
  const started = card.state !== 'pre';
  const scoreCls = big ? 'text-3xl' : 'text-lg';
  return (
    <div className="flex min-w-[72px] flex-col items-center">
      {started ? (
        <span data-k="score" className={`${scoreCls} font-extrabold tabular-nums`}>
          {card.home.score || 0} – {card.away.score || 0}
        </span>
      ) : (
        <span className={`${big ? 'text-xl' : 'text-base'} font-bold tabular-nums`}>{fmtTime(card.kickoff)}</span>
      )}
      <span data-k="clock" className="mt-0.5 text-[11px] text-gray-500 dark:text-gray-400">
        {card.state === 'in' ? <LivePill label={card.statusDetail || 'LIVE'} /> : card.statusDetail || fmtDate(card.kickoff)}
      </span>
    </div>
  );
}

/** Tappable scoreboard row. */
export function MatchRow({ card, onOpen }: { card: MatchCard; onOpen: () => void }) {
  return (
    <button
      onClick={onOpen}
      className={`w-full rounded-xl border px-3 py-2 text-left transition-colors hover:bg-gray-50 dark:hover:bg-white/5 ${
        card.state === 'in'
          ? 'border-lfc/60 bg-lfc/5'
          : 'border-gray-200 dark:border-white/10'
      }`}
    >
      <div className="mb-1 flex justify-between text-[11px] text-gray-500 dark:text-gray-400">
        <span className="truncate">{card.competition}</span>
        {card.state !== 'pre' && <span>{fmtDate(card.kickoff)}</span>}
      </div>
      <div className="flex items-center gap-2">
        <div className="flex flex-1 items-center gap-2 overflow-hidden">
          <TeamBadge team={card.home} />
          <span className="truncate text-sm font-semibold">{card.home.name}</span>
        </div>
        <ScoreOrTime card={card} />
        <div className="flex flex-1 items-center justify-end gap-2 overflow-hidden">
          <span className="truncate text-right text-sm font-semibold">{card.away.name}</span>
          <TeamBadge team={card.away} />
        </div>
      </div>
    </button>
  );
}

/** Centered message for loading / error / empty states. */
export function Notice({ children }: { children: ReactNode }) {
  return <div className="p-6 text-center text-sm text-gray-500 dark:text-gray-400">{children}</div>;
}
