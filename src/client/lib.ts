/** Client helpers: API calls, polling hook, date formatting. */
import { useEffect, useRef, useState, useSyncExternalStore, type MouseEvent } from 'react';
import {
  addWebViewModeListener,
  getWebViewMode,
  removeWebViewModeListener,
  requestExpandedMode,
} from '@devvit/web/client';
import type { ApiError, MatchCard } from '../shared/api.ts';

/**
 * True when shown inside the feed (not Reddit's expanded view). Reddit disallows scrolling in
 * inline web views (scroll trap), so inline layouts must fit without scrolling.
 */
function isInline(): boolean {
  // expanded.html is only ever opened as the full view, whatever mode Reddit reports.
  if (document.documentElement.hasAttribute('data-expanded')) return false;
  try {
    return getWebViewMode() === 'inline';
  } catch {
    return false; // outside Reddit (e.g. the shareable preview)
  }
}

/** Tells React when Reddit switches this web view between inline and expanded. */
function onModeChange(notify: () => void) {
  addWebViewModeListener(notify);
  return () => removeWebViewModeListener(notify);
}

/** isInline() that stays current: Reddit can expand a page that is already open, without reloading it. */
export const useInline = (): boolean => useSyncExternalStore(onModeChange, isInline);

const OPEN_MATCH_KEY = 'lfc-open-match';

/**
 * Opens Reddit's full view. That loads a fresh page, so when a match was opened from the
 * scoreboard post, `card` is left in storage for the new page to go straight to it.
 */
export function openExpanded(e: MouseEvent, card?: MatchCard) {
  try {
    if (card) localStorage.setItem(OPEN_MATCH_KEY, JSON.stringify({ card, at: Date.now() }));
    else localStorage.removeItem(OPEN_MATCH_KEY);
  } catch {
    // Storage blocked: the full view opens on the scoreboard instead.
  }
  requestExpandedMode(e.nativeEvent, 'expanded');
}

/** The match openExpanded() left for this page in the last 30 seconds, if any. */
export function handedOverMatch(): MatchCard | null {
  if (isInline()) return null;
  try {
    const saved = JSON.parse(localStorage.getItem(OPEN_MATCH_KEY) ?? 'null') as { card: MatchCard; at: number } | null;
    return saved && Date.now() - saved.at < 30_000 ? saved.card : null;
  } catch {
    return null;
  }
}

/** GET/POST JSON against our own server's /api routes. `signal` can cancel the request. */
export async function apiFetch<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    ...(body !== undefined && { body: JSON.stringify(body) }),
    ...(signal && { signal }),
  });
  const data = (await res.json()) as T | ApiError;
  if (!res.ok || (data as ApiError).type === 'error') {
    throw new Error((data as ApiError).message ?? `HTTP ${res.status}`);
  }
  return data as T;
}

/** Give up on a refresh after this long: one that never answered would otherwise stop all later ones. */
const REFRESH_TIMEOUT = 15_000;

/**
 * Loads `path` and refreshes it every `intervalMs(data)` ms — so live matches
 * can poll every 10s and quiet ones every few minutes. `onUpdate` gets each refresh with the one
 * before it, unless that was a while ago (phone locked, say): what changed is then old news.
 * Coming back to the page refreshes straight away, as phones pause the timer while it's hidden.
 */
export function usePolling<T>(
  path: string,
  intervalMs: (data: T | null) => number,
  onUpdate?: (before: T, after: T) => void
) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Keep the latest interval rule and callback without restarting the polling loop.
  const intervalRef = useRef(intervalMs);
  const onUpdateRef = useRef(onUpdate);
  useEffect(() => {
    intervalRef.current = intervalMs;
    onUpdateRef.current = onUpdate;
  });

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    let latest: T | null = null;
    let loadedAt = 0;
    const tick = async () => {
      timer = undefined;
      try {
        const before = latest;
        const recent = Date.now() - loadedAt < 60_000;
        latest = await apiFetch<T>(path, undefined, AbortSignal.timeout(REFRESH_TIMEOUT));
        loadedAt = Date.now();
        if (!cancelled) {
          if (before && recent) onUpdateRef.current?.(before, latest);
          setData(latest);
          setError(null);
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
      if (!cancelled) timer = setTimeout(() => void tick(), intervalRef.current(latest));
    };
    /** Skips the wait when the page is shown again. No timer means a refresh is already under way. */
    const onVisible = () => {
      if (document.hidden || timer === undefined) return;
      clearTimeout(timer);
      void tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    void tick();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [path]);

  return { data, setData, error };
}

/** Gap between refreshes while a match is live or about to start. */
export const LIVE_REFRESH = 10_000;

/** True from 5 minutes before kick-off until it starts. Late starts are covered for half an hour. */
export function startingSoon(card: MatchCard): boolean {
  // Minutes until kick-off (negative once it's due).
  const mins = (Date.parse(card.kickoff) - Date.now()) / 60_000;
  return card.state === 'pre' && mins < 5 && mins > -30;
}

/** "Sat 1 Nov" in the viewer's own time zone. */
export const fmtDate = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });

/** "16:30" in the viewer's own time zone. */
export const fmtTime = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

/** Icon for a feed/summary item kind. */
export const KIND_ICON: Record<string, string> = {
  goal: '⚽',
  'own-goal': '⚽',
  penalty: '⚽',
  red: '🟥',
  yellow: '🟨',
  sub: '🔁',
  var: '📺',
  marker: '⏱️',
  other: '•',
};
