/**
 * Pure timing rules for when each thread job should run. Kept free of Devvit
 * imports so it can be unit-tested with plain Node.
 */
import type { DashboardConfig } from './config.ts';

export const MIN = 60_000;
export const HOUR = 60 * MIN;

/** Stop polling for full time this long after kickoff (covers ET + pens + delays). */
export const POLL_GIVE_UP_AFTER = 5 * HOUR;
/** A match thread is still worth posting late until this long after kickoff. */
export const MATCH_THREAD_LATE_LIMIT = 100 * MIN;

/** "Remind Me" DMs go out this long before kickoff. */
export const REMINDER_LEAD = 5 * MIN;
/** Votes and score picks close this long before kickoff. */
export const VOTING_LOCK = 5 * MIN;

/** Gap between live match-thread updates (score block, goal comments). */
export const LIVE_INTERVAL = MIN / 2;

/** The post-match thread's pin is taken off this long after the thread goes up. */
export const UNPIN_AFTER = 6 * HOUR;

/**
 * Job slots: the pre-match and match threads, the full-time poll (which posts the
 * post-match thread), the "Remind Me" DMs and the live match-thread updater.
 */
export type JobSlot = 'pre' | 'match' | 'poll' | 'remind' | 'live';

/**
 * How far ahead of kickoff the pre-match thread can go up, in hours. Used to
 * size the matchday check's look-ahead window. "Day before" can be up to 48h
 * (a 23:00 kickoff with a 00:00 pre-match time).
 */
export function preMatchLeadHours(
  config: Pick<DashboardConfig, 'preMatchTiming' | 'preMatchHoursBefore'>
): number {
  return config.preMatchTiming === 'dayBefore' ? 48 : config.preMatchHoursBefore;
}

/** UK clock offset from UTC (0 for GMT, 1h for BST) in force at `utcMs`. */
function ukOffsetMs(utcMs: number): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
  }).formatToParts(utcMs);
  const p = (type: string) => Number(parts.find((x) => x.type === type)?.value);
  const local = Date.UTC(p('year'), p('month') - 1, p('day'), p('hour'), p('minute'));
  return local - Math.floor(utcMs / MIN) * MIN;
}

/** UK calendar date at `utcMs`, as YYYY-MM-DD (the en-CA format). */
export const ukDate = (utcMs: number): string =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/London',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(utcMs);

/** `hour`:00 UK time on the UK calendar day before kickoff, as UTC ms. */
export function ukDayBeforeAt(kickoffMs: number, hour: number): number {
  const [y, m, d] = ukDate(kickoffMs).split('-').map(Number) as [number, number, number];
  // Treat the wall-clock time as UTC, then shift back by the UK offset at that moment.
  const asUtc = Date.UTC(y, m - 1, d - 1, hour);
  return asUtc - ukOffsetMs(asUtc);
}

/**
 * Works out when each slot should run, or null if it is too late to bother.
 * Overdue-but-still-useful slots (e.g. app installed 2h before kickoff) run
 * in one minute.
 */
export function plannedTimes(
  kickoffIso: string,
  config: Pick<
    DashboardConfig,
    | 'preMatchTiming'
    | 'preMatchHoursBefore'
    | 'preMatchDayBeforeHour'
    | 'matchMinutesBefore'
    | 'postMatchPollStartMinutes'
  >,
  now: number
): Record<JobSlot, Date | null> {
  const kickoff = new Date(kickoffIso).getTime();
  const soon = now + MIN;
  const pick = (due: number, lastUseful: number) =>
    now >= lastUseful ? null : new Date(Math.max(due, soon));
  return {
    pre: pick(
      config.preMatchTiming === 'dayBefore'
        ? ukDayBeforeAt(kickoff, config.preMatchDayBeforeHour)
        : kickoff - config.preMatchHoursBefore * HOUR,
      kickoff
    ),
    match: pick(
      kickoff - config.matchMinutesBefore * MIN,
      kickoff + MATCH_THREAD_LATE_LIMIT
    ),
    poll: pick(
      kickoff + config.postMatchPollStartMinutes * MIN,
      kickoff + POLL_GIVE_UP_AFTER
    ),
    remind: pick(kickoff - REMINDER_LEAD, kickoff),
    live: pick(kickoff, kickoff + POLL_GIVE_UP_AFTER),
  };
}
