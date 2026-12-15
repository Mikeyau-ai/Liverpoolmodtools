/**
 * Matchday engine: the periodic checker that finds Liverpool fixtures on ESPN,
 * schedules pre-match / match / post-match jobs, and the posting itself.
 */
import { context, reddit, redis, scheduler } from '@devvit/web/server';
import { competitionOn, getConfig } from './config.ts';
import {
  getMatchDetails,
  getUpcomingFixtures,
  isAbandoned,
  type Fixture,
  type Team,
} from './espn.ts';
import { scorePicks } from './fan.ts';
import { eventComment, eventKey, liveBlock } from './fanrules.ts';
import { KIND_LABEL, renderThread, type ThreadKind } from './templates.ts';

import {
  HOUR,
  LIVE_INTERVAL,
  MIN,
  plannedTimes,
  POLL_GIVE_UP_AFTER,
  preMatchLeadHours,
  type JobSlot,
} from './timing.ts';

/** Gap between full-time checks once polling has started. */
const POLL_INTERVAL = 3 * MIN;

/** What we remember about one tracked fixture. */
export type MatchState = {
  fixture: Fixture;
  /** Pending scheduler job ids, keyed by slot. */
  jobs: Partial<Record<JobSlot, string>>;
  /** When each pending job is due (ISO), for display in the dashboard. */
  runAt: Partial<Record<JobSlot, string>>;
  /** Posted threads (`interactive` = match-centre card rather than a text post). */
  posts: Partial<Record<ThreadKind, { id: string; url: string; interactive?: boolean }>>;
  /** "Remind Me" DMs already sent for this fixture. */
  remindersSent?: boolean;
  /** Goals/red cards already commented in the match thread (see fanrules.eventKey). */
  seenEvents?: string[];
  /** Last live block written into the text match thread, to skip no-op edits. */
  lastLiveBlock?: string;
};

const TRACKED_KEY = 'lfc:tracked'; // hash: eventId -> kickoff ISO
const LOG_KEY = 'lfc:log';
const stateKey = (eventId: string) => `lfc:match:${eventId}`;
const postedKey = (eventId: string) => `lfc:posted:${eventId}`; // hash: kind -> postId|'pending'

// ---------------------------------------------------------------- state/log

/** Reads one fixture's state, or undefined if we have never tracked it. */
export async function getState(eventId: string): Promise<MatchState | undefined> {
  const raw = await redis.get(stateKey(eventId));
  return raw ? (JSON.parse(raw) as MatchState) : undefined;
}

/** Writes one fixture's state; expires 14 days after we last touched it. */
async function saveState(state: MatchState): Promise<void> {
  await redis.set(stateKey(state.fixture.eventId), JSON.stringify(state), {
    expiration: new Date(Date.now() + 14 * 24 * HOUR),
  });
}

/** All tracked fixtures, soonest first. */
export async function getTrackedStates(): Promise<MatchState[]> {
  const tracked = await redis.hGetAll(TRACKED_KEY);
  const states = await Promise.all(Object.keys(tracked).map(getState));
  return states
    .filter((s): s is MatchState => Boolean(s))
    .sort((a, b) => a.fixture.kickoff.localeCompare(b.fixture.kickoff));
}

/** Appends a line to the activity log shown in the dashboard (last 30 kept). */
export async function log(message: string): Promise<void> {
  console.log(`[lfc] ${message}`);
  const raw = await redis.get(LOG_KEY);
  const lines: string[] = raw ? JSON.parse(raw) : [];
  lines.unshift(`${new Date().toISOString().slice(0, 16)}Z ${message}`);
  await redis.set(LOG_KEY, JSON.stringify(lines.slice(0, 30)));
}

/** Recent activity log lines, newest first. */
export async function getLog(): Promise<string[]> {
  const raw = await redis.get(LOG_KEY);
  return raw ? JSON.parse(raw) : [];
}

const fixtureName = (f: Fixture) => `${f.home} v ${f.away}`;

/** Which side a fixture is for (fixtures saved before women's support are men's). */
export const teamOf = (f: Fixture): Team => f.team ?? 'men';

/** Upcoming fixtures for every side that is switched on; one side failing doesn't stop the other. */
async function fixturesForTeams(teams: Team[]): Promise<Fixture[]> {
  const lists = await Promise.all(
    teams.map((t) =>
      getUpcomingFixtures(t).catch(async (err) => {
        await log(`Couldn't read ${t}'s fixtures from ESPN: ${String(err)}`);
        return [] as Fixture[];
      })
    )
  );
  return lists.flat().sort((a, b) => a.kickoff.localeCompare(b.kickoff));
}

// ---------------------------------------------------------------- scheduling

/** Schedules one job and records it on the state object (caller saves). */
async function schedule(
  state: MatchState,
  slot: JobSlot,
  runAt: Date
): Promise<void> {
  const name =
    slot === 'poll'
      ? 'post-match-poll'
      : slot === 'remind'
        ? 'send-reminders'
        : slot === 'live'
          ? 'live-update'
          : 'post-thread';
  const id = await scheduler.runJob({
    name,
    runAt,
    data: { eventId: state.fixture.eventId, kind: slot },
  });
  state.jobs[slot] = id;
  state.runAt[slot] = runAt.toISOString();
}

/** Cancels every pending job for a fixture (used when kickoff moves). */
async function cancelAll(state: MatchState): Promise<void> {
  for (const id of Object.values(state.jobs)) {
    if (!id) continue;
    try {
      await scheduler.cancelJob(id);
    } catch (err) {
      // Already ran or was removed — nothing to cancel.
      console.warn('cancelJob failed', id, err);
    }
  }
  state.jobs = {};
  state.runAt = {};
}

/** Summary returned to the menu action so mods see what happened. */
export type CheckResult = { tracked: number; scheduled: number; message: string };

/**
 * The daily/periodic checker. Reads ESPN, picks fixtures inside the posting
 * window, and makes sure each has its jobs scheduled. Safe to run repeatedly:
 * it only schedules slots that have no pending job and have not posted.
 *
 * @param reschedule cancel and re-plan all pending jobs (after timing changes).
 */
export async function runMatchdayCheck(reschedule = false): Promise<CheckResult> {
  const config = await getConfig();
  const teams = (['men', 'women'] as const).filter((t) => config.teams[t].on);
  // Competitions switched off are never tracked, so they get no jobs at all.
  const fixtures = (await fixturesForTeams(teams)).filter((f) =>
    competitionOn(config.teams[teamOf(f)], teamOf(f), f.leagueSlug)
  );
  const now = Date.now();
  // Look far enough ahead that the pre-match thread can be scheduled on time
  // even if the 6-hourly cron runs just after the window opens.
  const lookAheadHours = preMatchLeadHours(config) + 12;
  const horizon = now + lookAheadHours * HOUR;
  const window = fixtures.filter((f) => {
    const k = new Date(f.kickoff).getTime();
    return k > now - POLL_GIVE_UP_AFTER && k < horizon;
  });

  let scheduled = 0;
  for (const fixture of window) {
    const existing = await getState(fixture.eventId);
    const state: MatchState = existing ?? {
      fixture,
      jobs: {},
      runAt: {},
      posts: {},
    };

    // Kickoff moved (TV pick, postponement) — throw away old jobs.
    if (existing && existing.fixture.kickoff !== fixture.kickoff) {
      await log(
        `${fixtureName(fixture)}: kickoff moved ${existing.fixture.kickoff} -> ${fixture.kickoff}, rescheduling`
      );
      await cancelAll(state);
    } else if (reschedule) {
      await cancelAll(state);
    }
    state.fixture = fixture;

    if (isAbandoned(fixture.statusName)) {
      await cancelAll(state);
      await log(`${fixtureName(fixture)}: ${fixture.statusName}, no threads scheduled`);
    } else {
      const times = plannedTimes(fixture.kickoff, config, now);
      const liveWanted = config.liveThreadUpdates || config.goalComments;
      for (const slot of ['pre', 'match', 'poll', 'remind', 'live'] as const) {
        if (slot === 'remind' && state.remindersSent) continue;
        if (slot === 'live' && !liveWanted) continue;
        // The thread a slot posts (none for remind/live); skip once it's up.
        const kind: ThreadKind | null =
          slot === 'poll' ? 'post' : slot === 'pre' || slot === 'match' ? slot : null;
        const at = times[slot];
        // A job still "pending" 10+ min after its due time crashed before
        // clearing itself — treat it as gone so it gets scheduled again.
        const due = state.runAt[slot];
        const pending =
          state.jobs[slot] && !(due && Date.parse(due) < now - 10 * MIN);
        if (!at || pending || (kind && state.posts[kind])) continue;
        await schedule(state, slot, at);
        scheduled++;
      }
    }

    await saveState(state);
    await redis.hSet(TRACKED_KEY, { [fixture.eventId]: fixture.kickoff });
  }

  // Forget fixtures that have dropped out of the window.
  const tracked = await redis.hGetAll(TRACKED_KEY);
  const stale = Object.entries(tracked)
    .filter(([, kickoff]) => new Date(kickoff).getTime() < now - 2 * POLL_GIVE_UP_AFTER)
    .map(([id]) => id);
  if (stale.length) await redis.hDel(TRACKED_KEY, stale);

  const message = window.length
    ? `${window.length} fixture(s) in window, ${scheduled} job(s) scheduled. Next: ${fixtureName(window[0]!)} ${window[0]!.kickoff}`
    : teams.length
      ? `No Liverpool fixture in the next ${lookAheadHours}h`
      : "Both men's and women's threads are switched off";
  await log(`Matchday check: ${message}`);
  return { tracked: window.length, scheduled, message };
}

// ---------------------------------------------------------------- posting

/** Result of a posting attempt, surfaced to logs and the "post now" toast. */
export type PostResult = { ok: boolean; message: string; url?: string };

/**
 * Posts one thread for a fixture. Respects the dashboard on/off toggles unless
 * `manual` is set, and never double-posts unless `force` is set.
 */
export async function postThread(
  eventId: string,
  kind: ThreadKind,
  opts: { manual?: boolean; force?: boolean } = {}
): Promise<PostResult> {
  const config = await getConfig();
  const state = await getState(eventId);
  if (!state) return { ok: false, message: `Unknown fixture ${eventId}` };
  const label = `${KIND_LABEL[kind]} thread for ${fixtureName(state.fixture)}`;

  // Job has fired, so it is no longer pending.
  if (kind === 'pre' || kind === 'match') {
    delete state.jobs[kind];
    delete state.runAt[kind];
  }

  // Re-checked here because jobs scheduled earlier fire after a switch is turned off.
  const side = teamOf(state.fixture);
  const team = config.teams[side];
  const wanted =
    team.on && team.enabled[kind] && competitionOn(team, side, state.fixture.leagueSlug);
  if (!opts.manual && !wanted) {
    await saveState(state);
    await log(`${label}: skipped (auto-post is OFF)`);
    return { ok: false, message: `${KIND_LABEL[kind]} auto-post is off` };
  }

  // Claim the slot atomically so overlapping jobs/menu clicks can't double-post.
  if (opts.force) await redis.hDel(postedKey(eventId), [kind]);
  const claimed = await redis.hSetNX(postedKey(eventId), kind, 'pending');
  if (!claimed) {
    await saveState(state);
    const existing = state.posts[kind]?.url;
    await log(`${label}: already posted, skipping`);
    return {
      ok: false,
      message: existing ? `Already posted: ${existing}` : 'Already posted or in progress',
    };
  }

  try {
    const details = await getMatchDetails(eventId, state.fixture.leagueSlug);
    const { title, body } = renderThread(config.templates[kind], details, {
      preThreadUrl: state.posts.pre?.url,
      matchThreadUrl: state.posts.match?.url,
    });

    // Pre-match and match threads can be an interactive match centre (like Global Scoreboard);
    // the rendered template then becomes its text fallback (old Reddit / 3rd-party apps).
    // Before kickoff the match centre shows the countdown, poll and form.
    const interactive =
      (kind === 'pre' && config.interactivePreMatchThread) ||
      (kind === 'match' && config.interactiveMatchThread) ||
      (kind === 'post' && config.interactivePostMatchThread);
    const post =
      interactive
        ? await reddit.submitCustomPost({
            subredditName: context.subredditName,
            title,
            entry: 'default',
            postData: { view: 'match', eventId, leagueSlug: state.fixture.leagueSlug },
            textFallback: { text: body },
          })
        : await reddit.submitPost({
            subredditName: context.subredditName,
            title,
            text: body,
          });
    const url = `https://www.reddit.com${post.permalink}`;
    state.posts[kind] = { id: post.id, url, interactive };
    await redis.hSet(postedKey(eventId), { [kind]: post.id });

    // Thread housekeeping; failures here shouldn't undo a successful post.
    try {
      if (config.matchThreadSortNew) await post.setSuggestedCommentSort('NEW');
      if (kind === 'match') {
        if (config.stickyMatchThread) await post.sticky();
      }
      if (kind === 'post') {
        if (config.unstickyPrevious && state.posts.match) {
          const prev = await reddit.getPostById(state.posts.match.id as `t3_${string}`);
          if (prev.stickied) await prev.unsticky();
        }
        if (config.stickyPostMatchThread) await post.sticky();
      }
    } catch (err) {
      await log(`${label}: posted but sticky/sort failed: ${String(err)}`);
    }

    await saveState(state);
    await log(`${label}: posted ${url}${opts.manual ? ' (manual)' : ''}`);
    return { ok: true, message: `Posted ${label}`, url };
  } catch (err) {
    // Release the claim so a retry (manual or next job) can try again.
    await redis.hDel(postedKey(eventId), [kind]);
    await saveState(state);
    await log(`${label}: FAILED ${String(err)}`);
    return { ok: false, message: `Failed: ${String(err)}` };
  }
}

/**
 * Full-time poller. Posts the post-match thread once ESPN marks the match
 * completed (FT, AET or pens); otherwise re-schedules itself.
 */
export async function pollForFullTime(eventId: string): Promise<void> {
  const state = await getState(eventId);
  if (!state) return;
  delete state.jobs.poll;
  delete state.runAt.poll;

  const details = await getMatchDetails(eventId, state.fixture.leagueSlug).catch(
    (err) => {
      console.warn('poll fetch failed', err);
      return undefined;
    }
  );

  if (details?.completed) {
    await saveState(state);
    await onFullTime(state, Number(details.homeScore || 0), Number(details.awayScore || 0));
    await postThread(eventId, 'post');
    return;
  }
  if (details && isAbandoned(details.statusName)) {
    await saveState(state);
    await log(`${fixtureName(state.fixture)}: ${details.statusName}, no post-match thread`);
    return;
  }
  const kickoff = new Date(state.fixture.kickoff).getTime();
  if (Date.now() > kickoff + POLL_GIVE_UP_AFTER) {
    await saveState(state);
    await log(`${fixtureName(state.fixture)}: no full time after 5h, gave up polling`);
    return;
  }
  // Not finished yet (or ESPN hiccup) — check again shortly.
  await schedule(state, 'poll', new Date(Date.now() + POLL_INTERVAL));
  await saveState(state);
}

/** Full-time housekeeping: lock the match thread (if switched on) and score predictions. */
async function onFullTime(state: MatchState, home: number, away: number): Promise<void> {
  const config = await getConfig();
  const name = fixtureName(state.fixture);
  if (config.lockMatchThreadAtFullTime && state.posts.match) {
    try {
      const post = await reddit.getPostById(state.posts.match.id as `t3_${string}`);
      await post.lock();
      await log(`${name}: match thread locked at full time`);
    } catch (err) {
      await log(`${name}: couldn't lock match thread: ${String(err)}`);
    }
  }
  try {
    const n = await scorePicks(state.fixture.eventId, state.fixture.kickoff, home, away);
    if (n) await log(`${name}: scored ${n} score prediction(s) (${home}-${away})`);
  } catch (err) {
    await log(`${name}: scoring predictions FAILED: ${String(err)}`);
  }
}

/**
 * Live match-thread updater, every couple of minutes from kickoff to full time:
 * writes the live score block into a text match thread and comments new goals
 * and red cards. Does nothing for parts that are switched off.
 */
export async function liveUpdate(eventId: string): Promise<void> {
  const state = await getState(eventId);
  if (!state) return;
  delete state.jobs.live;
  delete state.runAt.live;
  const config = await getConfig();
  const name = fixtureName(state.fixture);
  const thread = state.posts.match;

  const details = await getMatchDetails(eventId, state.fixture.leagueSlug).catch((err) => {
    console.warn('live fetch failed', err);
    return undefined;
  });

  if (details && thread && details.state !== 'pre') {
    const post = await reddit.getPostById(thread.id as `t3_${string}`).catch(() => undefined);

    // Live score block on top of the text thread (interactive cards are live already).
    if (post && config.liveThreadUpdates && !thread.interactive) {
      const block = liveBlock(details);
      if (block !== state.lastLiveBlock) {
        try {
          const { body } = renderThread(config.templates.match, details, {
            preThreadUrl: state.posts.pre?.url,
            matchThreadUrl: thread.url,
          });
          await post.edit({ text: block + body });
          state.lastLiveBlock = block;
        } catch (err) {
          console.warn('live edit failed', err);
        }
      }
    }

    // One comment per new goal / red card.
    if (post && config.goalComments) {
      const seen = new Set(state.seenEvents ?? []);
      for (const e of [...details.goals, ...details.redCards]) {
        const key = eventKey(e);
        if (seen.has(key)) continue;
        try {
          await post.addComment({ text: eventComment(e, details) });
          seen.add(key);
        } catch (err) {
          console.warn('goal comment failed', err);
        }
      }
      state.seenEvents = [...seen];
    }
  }

  const kickoff = new Date(state.fixture.kickoff).getTime();
  const finished = Boolean(details?.completed || (details && isAbandoned(details.statusName)));
  if (finished || Date.now() > kickoff + POLL_GIVE_UP_AFTER) {
    await saveState(state);
    if (!finished) await log(`${name}: live updates stopped (no full time after 5h)`);
    return;
  }
  await schedule(state, 'live', new Date(Date.now() + LIVE_INTERVAL));
  await saveState(state);
}

/**
 * Sends the "Remind Me" DM to everyone who asked, ~5 minutes before kickoff.
 * Links to the match thread when one exists.
 */
export async function sendReminders(eventId: string): Promise<void> {
  const state = await getState(eventId);
  if (!state || state.remindersSent) return;
  delete state.jobs.remind;
  delete state.runAt.remind;
  state.remindersSent = true;
  await saveState(state);

  const users = Object.keys(await redis.hGetAll(remindKey(eventId)));
  const where = state.posts.match?.url ?? `https://www.reddit.com/r/${context.subredditName}`;
  let sent = 0;
  for (const to of users) {
    try {
      await reddit.sendPrivateMessage({
        to,
        subject: `Kickoff in 5 minutes: ${fixtureName(state.fixture)}`,
        text: `${fixtureName(state.fixture)} (${state.fixture.competition}) kicks off in about 5 minutes.

Follow along: ${where}

_You asked for this reminder on r/${context.subredditName}._`,
      });
      sent++;
    } catch (err) {
      console.warn('reminder DM failed', to, err);
    }
  }
  await log(`${fixtureName(state.fixture)}: sent ${sent}/${users.length} kickoff reminder(s)`);
}

/** Redis hash of usernames who tapped "Remind Me" for a fixture. */
export const remindKey = (eventId: string) => `lfc:remind:${eventId}`;
