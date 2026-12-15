/** Client helpers: API calls, polling hook, date formatting. */
import { useEffect, useRef, useState } from 'react';
import { getWebViewMode } from '@devvit/web/client';
import type { ApiError } from '../shared/api.ts';

/**
 * True when shown inside the feed (not Reddit's expanded view). Reddit disallows scrolling in
 * inline web views (scroll trap), so inline layouts must fit without scrolling.
 */
export function isInline(): boolean {
  try {
    return getWebViewMode() === 'inline';
  } catch {
    return false; // outside Reddit (e.g. the shareable preview)
  }
}

/** GET/POST JSON against our own server's /api routes. */
export async function apiFetch<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const data = (await res.json()) as T | ApiError;
  if (!res.ok || (data as ApiError).type === 'error') {
    throw new Error((data as ApiError).message ?? `HTTP ${res.status}`);
  }
  return data as T;
}

/**
 * Loads `path` and refreshes it every `intervalMs(data)` ms — so live matches
 * can poll every 20s and quiet ones every few minutes.
 */
export function usePolling<T>(path: string, intervalMs: (data: T | null) => number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Keep the latest interval rule without restarting the polling loop.
  const intervalRef = useRef(intervalMs);
  useEffect(() => {
    intervalRef.current = intervalMs;
  });

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    let latest: T | null = null;
    const tick = async () => {
      try {
        latest = await apiFetch<T>(path);
        if (!cancelled) {
          setData(latest);
          setError(null);
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
      if (!cancelled) timer = setTimeout(() => void tick(), intervalRef.current(latest));
    };
    void tick();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [path]);

  return { data, setData, error };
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
