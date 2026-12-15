/**
 * One fixture's progress: which jobs are queued, what has been posted, and what
 * happens when a match moves or a job fails. Nothing else reads or writes this
 * state directly; job handlers say what happened and this module records it.
 *
 * Two jobs can overlap (live updates and the full-time poll often do), so each
 * piece of state is its own Redis hash field and a change writes only the fields
 * it touched. One job can then never undo what another just recorded.
 */
import { redis, scheduler } from '@devvit/web/server';
import { competitionOn, type DashboardConfig } from './config.ts';
import type { Fixture, Team } from './espn.ts';
import type { ThreadKind } from './templates.ts';
import {
  HOUR,
  MIN,
  plannedTimes,
  POLL_GIVE_UP_AFTER,
  preMatchLeadHours,
  ukDate,
  type JobSlot,
} from './timing.ts';

/** What we remember about one tracked fixture. */
export type MatchState = {
  fixture: Fixture;
  /** Pending scheduler job ids, keyed by slot. */
  jobs: Partial<Record<JobSlot, string>>;
  /** Identity of each pending job, also in its data: tells the real job from a duplicate. */
  tokens?: Partial<Record<JobSlot, string>>;
  /** When each pending job is due (ISO), for display in the dashboard. */
  runAt: Partial<Record<JobSlot, string>>;
  /** Posted threads (`interactive` = match-centre card rather than a text post). */
  posts: Partial<Record<ThreadKind, { id: string; url: string; interactive?: boolean }>>;
  /** Failed goes at each job since it last worked. */
  retries?: Partial<Record<JobSlot, number>>;
  /** Submits whose outcome was never saved: the thread may be up. `titles` = those tried. */
  unsure?: Partial<Record<ThreadKind, { since: string; titles: string[] }>>;
  /** Kickoff that `posts` were put up for, once ESPN has changed it (small moves keep the same threads). */
  postedFor?: string;
  /** A different kickoff ESPN has started giving, and when first seen: ignored until confirmed. */
  newKickoff?: { kickoff: string; at: string };
  /** What was already done for other dates this match has had, by UK date, in case it moves back. */
  otherDates?: Record<string, Pick<MatchState, 'posts' | 'remindersSent'>>;
  /** "Remind Me" DMs already sent for this fixture. */
  remindersSent?: boolean;
  /** Full-time housekeeping (locking, scoring predictions) is done. */
  fullTimeDone?: boolean;
  /** Goals/red cards commented by versions up to 0.0.8 (now claimed in their own hash). */
  seenEvents?: string[];
  /** Last live block written into the text match thread, to skip no-op edits. */
  lastLiveBlock?: string;
};

/** A job that is now running: the state it started from, and its scheduler id and token. */
export type RunningJob = {
  eventId: string;
  slot: JobSlot;
  state: MatchState;
  id: string | undefined;
  token: string | undefined;
};

/** Each slot's scheduler task (see devvit.json) and the thread it leads to, if any. */
const SLOTS: Record<JobSlot, { task: string; thread: ThreadKind | null }> = {
  pre: { task: 'post-thread', thread: 'pre' },
  match: { task: 'post-thread', thread: 'match' },
  poll: { task: 'post-match-poll', thread: 'post' },
  remind: { task: 'send-reminders', thread: null },
  live: { task: 'live-update', thread: null },
};

/** The job that leads to a thread: post-match is driven by the full-time poll. */
export const slotFor = (kind: ThreadKind): JobSlot => (kind === 'post' ? 'poll' : kind);

/** Waits between goes when a job fails. After the last, the 6-hourly check picks it up. */
const RETRY_DELAYS = [2, 5, 10, 20, 30, 30, 30].map((m) => m * MIN);
/** A thread reserved this long without being posted was cut off part-way. */
const CLAIM_STALE_AFTER = 10 * MIN;
/** A job firing this long before its time is a leftover from before a change. */
const EARLY = 5 * MIN;
/** ESPN must give a changed kickoff for this long before it is believed: it can be wrong for a minute or two. */
const CONFIRM_AFTER = 5 * MIN;
/** Kickoff moving at least this far, to another UK date, makes it a new match day: threads go up again. */
const REARRANGED = 12 * HOUR;

const KEEP_DAYS = 14;
const TRACKED_KEY = 'lfc:tracked'; // hash: eventId -> kickoff ISO
const stateKey = (eventId: string) => `lfc:fixture:${eventId}`; // hash: see toFields
const oldStateKey = (eventId: string) => `lfc:match:${eventId}`; // JSON string, up to 0.0.8
const postedKey = (eventId: string) => `lfc:posted:${eventId}`; // hash: kind -> postId|'pending:<ISO>', remind -> '1'
const commentedKey = (eventId: string) => `lfc:commented:${eventId}`; // hash: event key -> '1'

// ---------------------------------------------------------------- state

/** Parts of the state stored one field per entry ("jobs.poll"), as different jobs write them. */
const SPLIT = ['jobs', 'tokens', 'runAt', 'retries', 'posts', 'unsure', 'otherDates'];

/** State as Redis hash fields, each value JSON. */
function toFields(state: Partial<MatchState>): Record<string, string> {
  const entries = Object.entries(state).flatMap(([key, value]): [string, unknown][] =>
    SPLIT.includes(key)
      ? Object.entries(value ?? {}).map(([sub, v]) => [`${key}.${sub}`, v])
      : [[key, value]]
  );
  return Object.fromEntries(
    entries.filter(([, v]) => v !== undefined).map(([k, v]) => [k, JSON.stringify(v)])
  );
}

/** The reverse of toFields. */
function fromFields(fields: Record<string, string>): MatchState {
  const state: Record<string, unknown> = { jobs: {}, runAt: {}, posts: {} };
  for (const [field, json] of Object.entries(fields)) {
    const [key, sub] = field.split('.') as [string, string | undefined];
    if (sub === undefined) state[key] = JSON.parse(json);
    else state[key] = { ...(state[key] as object | undefined), [sub]: JSON.parse(json) };
  }
  return state as MatchState;
}

/** Keeps a fixture's state for 14 more days. Only tidying up, so a failure is not an error. */
const keepState = (eventId: string) =>
  redis
    .expire(stateKey(eventId), KEEP_DAYS * 24 * 3600)
    .catch((err) => console.warn('expire failed', err));

/** Moves a fixture saved by 0.0.8 or older to the current storage, if there is one. */
async function migrateState(eventId: string): Promise<void> {
  const raw = await redis.get(oldStateKey(eventId));
  if (!raw) return;
  // NX: if two jobs do this at once, neither overwrites newer changes. `fixture` goes
  // last because getState takes it as the sign that everything else is there.
  const { fixture, ...rest } = toFields(JSON.parse(raw) as MatchState);
  for (const [field, json] of Object.entries(rest)) {
    await redis.hSetNX(stateKey(eventId), field, json);
  }
  if (fixture) await redis.hSetNX(stateKey(eventId), 'fixture', fixture);
  await keepState(eventId);
  await redis.del(oldStateKey(eventId));
}

/** Reads one fixture's state, or undefined if we have never tracked it. */
export async function getState(eventId: string): Promise<MatchState | undefined> {
  let fields = await redis.hGetAll(stateKey(eventId));
  if (!fields.fixture) {
    await migrateState(eventId);
    // Re-read even if there was nothing to move: another job may have just moved it.
    fields = await redis.hGetAll(stateKey(eventId));
  }
  return fields.fixture ? fromFields(fields) : undefined;
}

/** Applies one change to the latest saved state, writing only the fields it alters. */
export async function updateState(eventId: string, change: (s: MatchState) => void): Promise<void> {
  const state = await getState(eventId);
  if (!state) return;
  const before = toFields(state);
  change(state);
  const after = toFields(state);
  const changed = Object.entries(after).filter(([k, v]) => before[k] !== v);
  const removed = Object.keys(before).filter((k) => !(k in after));
  if (changed.length) await redis.hSet(stateKey(eventId), Object.fromEntries(changed));
  if (removed.length) await redis.hDel(stateKey(eventId), removed);
  await keepState(eventId);
}

/** All tracked fixtures, soonest first. */
export async function getTrackedStates(): Promise<MatchState[]> {
  const tracked = await redis.hGetAll(TRACKED_KEY);
  const states = await Promise.all(Object.keys(tracked).map(getState));
  return states
    .filter((s): s is MatchState => Boolean(s))
    .sort((a, b) => a.fixture.kickoff.localeCompare(b.fixture.kickoff));
}

/** Drops fixtures that finished a while ago from the tracked list. */
export async function forgetOldFixtures(now: number): Promise<void> {
  const tracked = await redis.hGetAll(TRACKED_KEY);
  const stale = Object.entries(tracked)
    .filter(([, kickoff]) => new Date(kickoff).getTime() < now - 2 * POLL_GIVE_UP_AFTER)
    .map(([id]) => id);
  if (stale.length) await redis.hDel(TRACKED_KEY, stale);
}

// ---------------------------------------------------------------- what is wanted

/** Which side a fixture is for (fixtures saved before women's support are men's). */
export const teamOf = (f: Fixture): Team => f.team ?? 'men';

/** True when this fixture's side and competition are switched on. */
export function fixtureOn(config: DashboardConfig, f: Fixture): boolean {
  const side = teamOf(f);
  const team = config.teams[side];
  return team.on && competitionOn(team, side, f.leagueSlug);
}

/** True when the app should post this thread by itself. */
export const threadOn = (config: DashboardConfig, f: Fixture, kind: ThreadKind): boolean =>
  fixtureOn(config, f) && config.teams[teamOf(f)].enabled[kind];

/** Where one thread stands, for the dashboard. `due` is set only when it is queued. */
export function threadStatus(
  s: MatchState,
  kind: ThreadKind,
  config: DashboardConfig
): { status: 'posted' | 'off' | 'queued' | 'notQueued'; due?: string } {
  if (s.posts[kind]) return { status: 'posted' };
  // Jobs stay scheduled while a switch is off, but posting skips them.
  if (!threadOn(config, s.fixture, kind)) return { status: 'off' };
  const due = s.runAt[slotFor(kind)];
  return due ? { status: 'queued', due } : { status: 'notQueued' };
}

/**
 * True when a job still has something to do. With a competition switched off no
 * threads are posted, but fans can still ask for reminders and predict scores
 * on the scoreboard, so those two jobs run regardless.
 */
function slotNeeded(slot: JobSlot, s: MatchState, config: DashboardConfig): boolean {
  const on = fixtureOn(config, s.fixture);
  const { thread } = SLOTS[slot];
  if (thread && s.posts[thread]) return false;
  if (slot === 'remind') return !s.remindersSent;
  if (slot === 'live') return on && (config.liveThreadUpdates || config.goalComments);
  if (slot === 'poll') return on || (config.scorePredictor && !s.fullTimeDone);
  return on;
}

/** Hours ahead the matchday check plans for: room for the pre-match thread plus two missed checks. */
export const lookAheadHours = (config: DashboardConfig): number => preMatchLeadHours(config) + 12;

/** True when a kickoff is close enough to plan for, and not long finished. */
export function inWindow(kickoff: string, config: DashboardConfig, now: number): boolean {
  const k = new Date(kickoff).getTime();
  return k > now - POLL_GIVE_UP_AFTER && k < now + lookAheadHours(config) * HOUR;
}

// ---------------------------------------------------------------- jobs

/** Schedules one job and records it. */
async function schedule(eventId: string, slot: JobSlot, runAt: Date): Promise<void> {
  const token = crypto.randomUUID();
  const id = await scheduler.runJob({
    name: SLOTS[slot].task,
    runAt,
    data: { eventId, kind: slot, token },
  });
  await updateState(eventId, (s) => {
    s.jobs[slot] = id;
    s.tokens = { ...s.tokens, [slot]: token };
    s.runAt[slot] = runAt.toISOString();
  });
}

/** Cancels every pending job for a fixture. */
async function cancelJobs(eventId: string): Promise<void> {
  const state = await getState(eventId);
  for (const id of Object.values(state?.jobs ?? {})) {
    try {
      await scheduler.cancelJob(id);
    } catch (err) {
      // Already ran or was removed — nothing to cancel.
      console.warn('cancelJob failed', id, err);
    }
  }
  await updateState(eventId, (s) => {
    s.jobs = {};
    s.runAt = {};
    delete s.tokens;
    delete s.retries;
  });
}

/**
 * Queues whatever a fixture still needs and doesn't already have pending.
 * Returns how many jobs were added.
 */
async function planJobs(eventId: string, config: DashboardConfig, now: number): Promise<number> {
  const state = await getState(eventId);
  if (!state) return 0;
  const times = plannedTimes(state.fixture.kickoff, config, now);
  let added = 0;
  for (const slot of Object.keys(SLOTS) as JobSlot[]) {
    const at = times[slot];
    // A job still "pending" 10+ min after its due time crashed before
    // clearing itself — treat it as gone so it gets scheduled again.
    const due = state.runAt[slot];
    const pending = state.jobs[slot] && !(due && Date.parse(due) < now - 10 * MIN);
    if (!at || pending || !slotNeeded(slot, state, config)) continue;
    await schedule(eventId, slot, at);
    added++;
  }
  return added;
}

/**
 * Called first by every job. Undefined means don't run: the fixture is unknown,
 * or this isn't the job on record (two checks at once can each queue one, and a
 * cancelled job can still fire). Jobs queued by 0.0.8 or older carry no token.
 */
export async function startJob(
  eventId: string,
  slot: JobSlot,
  token?: string
): Promise<RunningJob | undefined> {
  const state = await getState(eventId);
  if (!state) return undefined;
  const current = state.tokens?.[slot];
  if (token && current && token !== current) return undefined;
  const due = state.runAt[slot];
  if (due && Date.parse(due) > Date.now() + EARLY) return undefined;
  return { eventId, slot, state, id: state.jobs[slot], token };
}

/**
 * Called last by every job: clears its slot and, when `next` is given, queues the
 * next run. Does neither if the fixture was re-planned while the job was running.
 */
export async function finishJob(job: RunningJob, next?: Date): Promise<void> {
  let replanned = false;
  await updateState(job.eventId, (s) => {
    replanned = s.jobs[job.slot] !== job.id;
    if (replanned) return;
    delete s.jobs[job.slot];
    delete s.runAt[job.slot];
    delete s.tokens?.[job.slot];
    delete s.retries?.[job.slot];
  });
  if (next && !replanned) await schedule(job.eventId, job.slot, next);
}

/**
 * Called instead of finishJob when a job failed: tries again shortly, a few
 * times, while it is still worth doing. Returns when, or undefined if it gave up.
 */
export async function retryJob(job: RunningJob, config: DashboardConfig): Promise<Date | undefined> {
  const latest = await getState(job.eventId);
  const goes = latest?.retries?.[job.slot] ?? 0;
  const delay = RETRY_DELAYS[goes];
  const next = delay === undefined ? undefined : new Date(Date.now() + delay);
  // plannedTimes gives null once it is too late for this job to be useful.
  const useful =
    next && latest && plannedTimes(latest.fixture.kickoff, config, next.getTime())[job.slot];
  await finishJob(job, useful ? next : undefined);
  if (!useful) return undefined;
  await updateState(job.eventId, (s) => {
    s.retries = { ...s.retries, [job.slot]: goes + 1 };
  });
  return next;
}

// ---------------------------------------------------------------- fixture changes

/** Whether to believe ESPN's kickoff: it is the one we have, or has been given for CONFIRM_AFTER. */
export async function kickoffConfirmed(state: MatchState, kickoff: string): Promise<boolean> {
  const { eventId } = state.fixture;
  const seen = state.newKickoff;
  if (kickoff === state.fixture.kickoff) {
    if (seen) {
      await updateState(eventId, (s) => {
        delete s.newKickoff;
      });
    }
    return true;
  }
  if (seen?.kickoff === kickoff) return Date.now() - Date.parse(seen.at) >= CONFIRM_AFTER;
  await updateState(eventId, (s) => {
    s.newKickoff = { kickoff, at: new Date().toISOString() };
  });
  return false;
}

/** Puts a job off until a changed kickoff can be confirmed. It checks again when it runs. */
export const awaitConfirmation = (job: RunningJob): Promise<void> =>
  finishJob(job, new Date(Date.now() + CONFIRM_AFTER));

/**
 * Brings a fixture's next job forward to confirm a changed kickoff, as the next
 * check is hours away. If the change was a blip the job is put back (see stillDue).
 */
export async function confirmSoon(eventId: string): Promise<void> {
  const state = await getState(eventId);
  const now = Date.now();
  const [next] = (Object.entries(state?.runAt ?? {}) as [JobSlot, string][])
    .filter(([, at]) => Date.parse(at) > now)
    .sort(([, a], [, b]) => a.localeCompare(b));
  if (!next || Date.parse(next[1]) <= now + CONFIRM_AFTER) return;
  const old = state?.jobs[next[0]];
  await schedule(eventId, next[0], new Date(now + CONFIRM_AFTER));
  if (old) await scheduler.cancelJob(old).catch((err) => console.warn('cancelJob failed', err));
}

/**
 * Records a new kickoff and drops the jobs timed for the old one. A move to
 * another day also sets aside what was posted, so the new date gets its own
 * threads; if it moves back, the first date's threads count again. Distance is
 * measured from the kickoff the threads were for, not from the last small move.
 */
async function moveKickoff(state: MatchState, kickoff: string): Promise<void> {
  const { eventId } = state.fixture;
  await cancelJobs(eventId);
  const postedFor = state.postedFor ?? state.fixture.kickoff;
  const [from, to] = [Date.parse(postedFor), Date.parse(kickoff)];
  const back = state.otherDates?.[ukDate(to)];
  const rearranged =
    ukDate(from) !== ukDate(to) &&
    (back !== undefined || (to > Date.now() && Math.abs(to - from) >= REARRANGED));
  if (rearranged) {
    await redis.del(postedKey(eventId), commentedKey(eventId));
    const marks = Object.entries(back?.posts ?? {}).map(([kind, post]) => [kind, post.id]);
    if (back?.remindersSent) marks.push(['remind', '1']);
    if (marks.length) await redis.hSet(postedKey(eventId), Object.fromEntries(marks));
  }
  await updateState(eventId, (s) => {
    // An overlapping job may have got here first.
    if (s.fixture.kickoff === kickoff) return;
    s.fixture.kickoff = kickoff;
    delete s.newKickoff;
    s.postedFor = rearranged ? kickoff : postedFor;
    if (!rearranged) return;
    const { posts, remindersSent } = s;
    s.otherDates = { ...s.otherDates, [ukDate(from)]: { posts, remindersSent } };
    s.posts = back?.posts ?? {};
    s.remindersSent = back?.remindersSent;
    delete s.unsure;
    delete s.fullTimeDone;
    delete s.seenEvents;
    delete s.lastLiveBlock;
  });
}

/**
 * Brings a fixture in line with ESPN: notes a new kickoff, then queues the jobs
 * it needs if it is close enough (none if it is called off). Safe to repeat.
 * Returns how many jobs were added.
 */
export async function syncFixture(
  fixture: Fixture,
  config: DashboardConfig,
  opts: { calledOff: boolean; replan?: boolean }
): Promise<number> {
  const { eventId } = fixture;
  const now = Date.now();
  const existing = await getState(eventId);
  if (!existing) {
    // Any "posted" marks left here are from a date so long ago its state expired.
    await redis.del(postedKey(eventId), commentedKey(eventId));
    await redis.hSet(stateKey(eventId), toFields({ fixture }));
    await keepState(eventId);
  } else {
    if (existing.fixture.kickoff !== fixture.kickoff) await moveKickoff(existing, fixture.kickoff);
    else if (opts.replan) await cancelJobs(eventId);
    await updateState(eventId, (s) => {
      s.fixture = fixture;
    });
  }
  if (opts.calledOff) await cancelJobs(eventId);
  if (!inWindow(fixture.kickoff, config, now)) {
    await redis.hDel(TRACKED_KEY, [eventId]);
    return 0;
  }
  await redis.hSet(TRACKED_KEY, { [eventId]: fixture.kickoff });
  return opts.calledOff ? 0 : planJobs(eventId, config, now);
}

/** True when a running job is well before its time, i.e. left over from an earlier plan. */
export function firedTooEarly(job: RunningJob, config: DashboardConfig): boolean {
  const now = Date.now();
  const due = plannedTimes(job.state.fixture.kickoff, config, now)[job.slot];
  return due !== null && due.getTime() > now + EARLY;
}

// ---------------------------------------------------------------- posted threads and comments

/** Reserves a thread so overlapping jobs and menu clicks can't post it twice. False = already taken. */
export async function claimThread(
  eventId: string,
  kind: ThreadKind,
  force = false
): Promise<boolean> {
  const key = postedKey(eventId);
  const pending = `pending:${new Date().toISOString()}`;
  if (force) await redis.hDel(key, [kind]);
  if (await redis.hSetNX(key, kind, pending)) return true;
  // A run that was cut off part-way never released its claim. Take it over; `unsure`
  // then makes the caller look for a post that run may have created.
  const since = /^pending:(.+)$/.exec((await redis.hGet(key, kind)) ?? '')?.[1];
  if (!since || Date.now() - Date.parse(since) < CLAIM_STALE_AFTER) return false;
  // Each cut-off claim can be taken over once, so two runs can't both get it.
  if (!(await redis.hSetNX(key, `${kind}:after:${since}`, '1'))) return false;
  await redis.hSet(key, { [kind]: pending });
  return true;
}

/** Gives up a reservation after a failure, so it can be tried again. */
export async function releaseThread(eventId: string, kind: ThreadKind): Promise<void> {
  await redis.hDel(postedKey(eventId), [kind]);
}

/** Notes a title about to be submitted, so the post can be found if the outcome is never saved. */
export async function noteSubmit(eventId: string, kind: ThreadKind, title: string): Promise<void> {
  await updateState(eventId, (s) => {
    const before = s.unsure?.[kind];
    s.unsure = {
      ...s.unsure,
      [kind]: {
        since: before?.since ?? new Date().toISOString(),
        titles: [...new Set([...(before?.titles ?? []), title])],
      },
    };
  });
}

/** Records a thread that is now up. */
export async function recordThread(
  eventId: string,
  kind: ThreadKind,
  post: { id: string; url: string; interactive: boolean }
): Promise<void> {
  await redis.hSet(postedKey(eventId), { [kind]: post.id });
  await updateState(eventId, (s) => {
    s.posts[kind] = post;
    delete s.unsure?.[kind];
  });
}

/** Reserves a fixture's reminder DMs, so overlapping jobs can't send them twice. False = already sent. */
export async function claimReminders(eventId: string): Promise<boolean> {
  const first = await redis.hSetNX(postedKey(eventId), 'remind', '1');
  await updateState(eventId, (s) => {
    s.remindersSent = true;
  });
  return Boolean(first);
}

/** Reserves one goal/red card for commenting. False = already commented. */
export async function claimComment(state: MatchState, key: string): Promise<boolean> {
  const { eventId } = state.fixture;
  // Up to 0.0.8 keys also listed the assist; matters only if the app is updated mid-match.
  if (state.seenEvents?.some((k) => k === key || k.startsWith(`${key},`))) return false;
  const first = await redis.hSetNX(commentedKey(eventId), key, '1');
  if (first) {
    // Only tidying up: not worth losing the comment over.
    await redis
      .expire(commentedKey(eventId), KEEP_DAYS * 24 * 3600)
      .catch((err) => console.warn('expire failed', err));
  }
  return Boolean(first);
}

/** Gives up a comment reservation after a failure, so the next update tries again. */
export async function releaseComment(eventId: string, key: string): Promise<void> {
  await redis.hDel(commentedKey(eventId), [key]);
}
