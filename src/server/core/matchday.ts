/**
 * Matchday engine: the periodic checker that finds Liverpool fixtures on ESPN,
 * and the jobs that post, update and follow up each thread. What is queued or
 * posted for a fixture is kept by lifecycle.ts.
 */
import { context, reddit, redis, scheduler } from '@devvit/web/server';
import { getConfig, type DashboardConfig } from './config.ts';
import {
  getMatchDetails,
  getUpcomingFixtures,
  isAbandoned,
  type Fixture,
  type MatchDetails,
  type Team,
} from './espn.ts';
import { getReminderNames, scorePicks } from './fan.ts';
import { eventComment, eventKey, liveBlock } from './fanrules.ts';
import {
  awaitConfirmation,
  claimComment,
  claimReminders,
  claimThread,
  confirmSoon,
  finishJob,
  firedTooEarly,
  fixtureOn,
  forgetOldFixtures,
  getState,
  getTrackedStates,
  inWindow,
  kickoffConfirmed,
  lookAheadHours,
  noteSubmit,
  recordThread,
  releaseComment,
  releaseThread,
  retryJob,
  slotFor,
  startJob,
  syncFixture,
  threadOn,
  updateState,
  type MatchState,
  type RunningJob,
} from './lifecycle.ts';
import { KIND_LABEL, renderThread, type ThreadKind } from './templates.ts';
import { LIVE_INTERVAL, MIN, POLL_GIVE_UP_AFTER, UNPIN_AFTER } from './timing.ts';

/** Gap between full-time checks once polling has started. */
const POLL_INTERVAL = MIN;

/** Waits between goes when a timed unpin fails. */
const UNPIN_RETRY_DELAYS = [5 * MIN, 30 * MIN, 120 * MIN];

const LOG_KEY = 'lfc:log';

// ---------------------------------------------------------------- log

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

// ---------------------------------------------------------------- matchday check

/** Summary returned to the menu action so mods see what happened. */
export type CheckResult = { tracked: number; scheduled: number; message: string };

/** True once a match is under way or over. */
const hasStarted = (d: MatchDetails) => d.state === 'in' || d.state === 'post';

/**
 * ESPN's kickoff, or the one we already have if ESPN's can't be right: yet to come
 * for a match under way, or hours ago for one that isn't over.
 */
function trustedKickoff(d: MatchDetails, known: string): string {
  const now = Date.now();
  const kickoff = Date.parse(d.kickoff);
  if (hasStarted(d) && kickoff > now) return known;
  // Over, and we still expect it later: it really was played earlier.
  if (d.state === 'post' && Date.parse(known) > now) return d.kickoff;
  return kickoff <= now - POLL_GIVE_UP_AFTER ? known : d.kickoff;
}

/**
 * The fixture list can lag behind a match's own page. When the list disagrees
 * with the kickoff we have, the match page decides, so the two can't move a
 * match back and forth. If it can't be read, nothing changes until the next check.
 * `unconfirmed` = it has changed, but too recently to act on.
 */
async function confirmKickoff(
  fixture: Fixture,
  state: MatchState | undefined
): Promise<{ fixture: Fixture; unconfirmed: boolean }> {
  if (!state) return { fixture, unconfirmed: false };
  const known = state.fixture.kickoff;
  let { kickoff } = fixture;
  if (kickoff !== known) {
    try {
      const details = await getMatchDetails(fixture.eventId, fixture.leagueSlug);
      kickoff = trustedKickoff(details, known);
    } catch (err) {
      console.warn('kickoff check failed', err);
      return { fixture: { ...fixture, kickoff: known }, unconfirmed: false };
    }
  }
  // With nothing queued there is nothing a wrong date could upset.
  const confirmed = (await kickoffConfirmed(state, kickoff)) || !Object.keys(state.jobs).length;
  return {
    fixture: { ...fixture, kickoff: confirmed ? kickoff : known },
    unconfirmed: !confirmed,
  };
}

/**
 * The daily/periodic checker. Reads ESPN, picks fixtures inside the posting
 * window, and makes sure each has its jobs scheduled. Safe to run repeatedly:
 * it only schedules slots that have no pending job and have not posted.
 *
 * @param reschedule cancel and re-plan all pending jobs (after timing changes).
 */
export async function runMatchdayCheck(reschedule = false): Promise<CheckResult> {
  const config = await getConfig();
  // The scoreboard always lists the men's fixtures, so their reminders and score
  // predictions need jobs even while threads are switched off (see lifecycle slotNeeded).
  const fixtures = await fixturesForTeams(config.teams.women.on ? ['men', 'women'] : ['men']);
  const now = Date.now();
  const known = new Map(
    (await getTrackedStates()).map((s) => [s.fixture.eventId, s.fixture.kickoff])
  );
  // Besides fixtures in the window, look at tracked ones that moved out of it: their jobs must go.
  const due = fixtures.filter((f) => {
    const kickoff = known.get(f.eventId);
    return inWindow(f.kickoff, config, now) || (kickoff !== undefined && kickoff !== f.kickoff);
  });

  let scheduled = 0;
  const upcoming: Fixture[] = [];
  for (const listed of due) {
    const state = await getState(listed.eventId);
    const before = state?.fixture.kickoff;
    const { fixture, unconfirmed } = await confirmKickoff(listed, state);
    const name = fixtureName(fixture);
    if (before && before !== fixture.kickoff) {
      await log(`${name}: kickoff moved ${before} -> ${fixture.kickoff}, rescheduling`);
    }
    const calledOff = isAbandoned(fixture.statusName);
    const on = fixtureOn(config, fixture);
    scheduled += await syncFixture(fixture, config, { calledOff, replan: reschedule });
    if (unconfirmed) await confirmSoon(fixture.eventId);
    if (calledOff && on) await log(`${name}: ${fixture.statusName}, no threads scheduled`);
    if (on && inWindow(fixture.kickoff, config, now)) upcoming.push(fixture);
  }
  await forgetOldFixtures(now);

  const next = upcoming[0];
  const message = next
    ? `${upcoming.length} fixture(s) in window, ${scheduled} job(s) scheduled. Next: ${fixtureName(next)} ${next.kickoff}`
    : config.teams.men.on || config.teams.women.on
      ? `No Liverpool fixture in the next ${lookAheadHours(config)}h`
      : "Both men's and women's threads are switched off";
  await log(`Matchday check: ${message}`);
  return { tracked: upcoming.length, scheduled, message };
}

/**
 * Last look before a job acts. False means it must stop: ESPN has changed the
 * kickoff. The first time that is seen the job just waits a few minutes, in case
 * it's a blip; once confirmed the fixture is re-planned and any job still wanted
 * is queued again (within a minute if it is already due).
 */
async function stillDue(
  job: RunningJob,
  details: MatchDetails,
  config: DashboardConfig
): Promise<boolean> {
  const { fixture } = job.state;
  const kickoff = trustedKickoff(details, fixture.kickoff);
  if (!(await kickoffConfirmed(job.state, kickoff))) {
    await awaitConfirmation(job);
    return false;
  }
  if (kickoff === fixture.kickoff && (hasStarted(details) || !firedTooEarly(job, config))) {
    return true;
  }
  if (kickoff !== fixture.kickoff) {
    await log(`${fixtureName(fixture)}: kickoff moved ${fixture.kickoff} -> ${kickoff}, rescheduling`);
  }
  await syncFixture({ ...fixture, kickoff }, config, { calledOff: false, replan: true });
  return false;
}

// ---------------------------------------------------------------- posting

/** Result of a posting attempt, surfaced to logs and the "post now" toast. */
export type PostResult = { ok: boolean; message: string; url?: string };

/** Threads whose pin each new thread takes over (its own kind = one posted again). */
const REPLACES: Record<ThreadKind, ThreadKind[]> = {
  pre: ['pre'],
  match: ['pre', 'match'],
  post: ['pre', 'match', 'post'],
};

/** Title as compared between what we sent and what Reddit returns ("&" can come back escaped). */
const plainTitle = (t: string) => t.replace(/&amp;/g, '&').trim();

/**
 * Looks for a thread Reddit created although we never saw it succeed. Throws
 * if Reddit can't be asked: better late than posted twice.
 */
async function findLostPost({ since, titles }: { since: string; titles: string[] }) {
  const app = await reddit.getAppUser();
  if (!app) throw new Error("couldn't check whether the thread is already up");
  const recent = await reddit
    .getPostsByUser({ username: app.username, sort: 'new', limit: 25 })
    .all();
  const tried = titles.map(plainTitle);
  return recent.find(
    (p) =>
      tried.includes(plainTitle(p.title)) &&
      p.subredditName === context.subredditName &&
      p.createdAt.getTime() >= Date.parse(since) - MIN
  );
}

/**
 * Creates the post on Reddit, or finds the one a failed attempt left behind.
 * Posting by hand goes ahead if that search fails, as the mod can see the sub.
 */
async function submitThread(
  state: MatchState,
  kind: ThreadKind,
  content: { title: string; body: string; interactive: boolean },
  opts: { manual?: boolean; force?: boolean }
) {
  const { eventId, leagueSlug } = state.fixture;
  const { title, body, interactive } = content;
  // Re-read: the run that left this behind may have ended after `state` was loaded.
  const unsure = (await getState(eventId))?.unsure?.[kind];
  if (unsure && !opts.force) {
    const lost = await findLostPost(unsure).catch((err) => {
      if (!opts.manual) throw err;
      console.warn('lost post lookup failed', err);
      return undefined;
    });
    if (lost) return lost;
  }
  await noteSubmit(eventId, kind, title);
  return interactive
    ? reddit.submitCustomPost({
        subredditName: context.subredditName,
        title,
        entry: 'default',
        postData: { view: 'match', eventId, leagueSlug },
        textFallback: { text: body },
      })
    : reddit.submitPost({
        subredditName: context.subredditName,
        title,
        text: body,
      });
}

/**
 * Posts one thread for a fixture. Respects the dashboard on/off toggles unless
 * `manual` is set, and never double-posts unless `force` is set. When a
 * scheduled (not manual) post fails it is tried again a few minutes later.
 * `token` identifies the scheduled job (see lifecycle startJob).
 */
export async function postThread(
  eventId: string,
  kind: ThreadKind,
  opts: { manual?: boolean; force?: boolean; token?: string | undefined } = {}
): Promise<PostResult> {
  const config = await getConfig();
  const state = await getState(eventId);
  if (!state) return { ok: false, message: `Unknown fixture ${eventId}` };
  const label = `${KIND_LABEL[kind]} thread for ${fixtureName(state.fixture)}`;
  const job = opts.manual ? undefined : await startJob(eventId, slotFor(kind), opts.token);
  if (!opts.manual && !job) return { ok: false, message: `${label} is not due yet` };

  // Re-checked here because jobs scheduled earlier fire after a switch is turned off.
  if (job && !threadOn(config, state.fixture, kind)) {
    await finishJob(job);
    await log(`${label}: skipped (auto-post is OFF)`);
    return { ok: false, message: `${KIND_LABEL[kind]} auto-post is off` };
  }

  // Any thread can be an interactive match centre (like Global Scoreboard); the
  // rendered template then becomes its text fallback (old Reddit / 3rd-party apps).
  // Before kickoff the match centre shows the countdown, poll and form.
  const interactive = {
    pre: config.interactivePreMatchThread,
    match: config.interactiveMatchThread,
    post: config.interactivePostMatchThread,
  }[kind];
  /** Logs a failure and, for a scheduled job, queues another go. */
  const failed = async (err: unknown): Promise<PostResult> => {
    const retryAt = job && (await retryJob(job, config));
    const again = retryAt ? ` (trying again at ${retryAt.toISOString().slice(11, 16)}Z)` : '';
    await log(`${label}: FAILED ${String(err)}${again}`);
    return { ok: false, message: `Failed: ${String(err)}` };
  };

  let details: MatchDetails;
  try {
    details = await getMatchDetails(eventId, state.fixture.leagueSlug);
  } catch (err) {
    return failed(err);
  }
  if (job && isAbandoned(details.statusName)) {
    await finishJob(job);
    await log(`${label}: not posted, ESPN says ${details.statusName}`);
    return { ok: false, message: `Match is ${details.statusName}` };
  }
  // Before claiming: re-planning can bring back an earlier date's claims, which must stay.
  if (job && kind !== 'post' && !(await stillDue(job, details, config))) {
    return { ok: false, message: 'Kickoff moved, rescheduled' };
  }

  if (!(await claimThread(eventId, kind, opts.force))) {
    if (job) await finishJob(job);
    const existing = state.posts[kind]?.url;
    await log(`${label}: already posted, skipping`);
    return {
      ok: false,
      message: existing ? `Already posted: ${existing}` : 'Already posted or in progress',
    };
  }

  let post: Awaited<ReturnType<typeof submitThread>>;
  try {
    const { title, body } = renderThread(config.templates[kind], details, {
      preThreadUrl: state.posts.pre?.url,
      matchThreadUrl: state.posts.match?.url,
    });
    post = await submitThread(state, kind, { title, body, interactive }, opts);
  } catch (err) {
    // Release the claim so a retry (manual or next job) can try again.
    await releaseThread(eventId, kind);
    return failed(err);
  }

  // The thread is up: from here on nothing may release the claim, or it could be posted twice.
  const url = `https://www.reddit.com${post.permalink}`;
  await recordThread(eventId, kind, { id: post.id, url, interactive });
  if (job) await finishJob(job);

  // Thread housekeeping; failures here shouldn't undo a successful post, or stop each other.
  const tidy = (what: string, run: () => Promise<unknown>) =>
    run().catch((err) => log(`${label}: posted but ${what} failed: ${String(err)}`));
  if (config.matchThreadSortNew) {
    await tidy('comment sort', () => post.setSuggestedCommentSort('NEW'));
  }
  // Unpin before pinning: Reddit only has two slots and the mods may be using one.
  for (const earlier of config.unstickyPrevious ? REPLACES[kind] : []) {
    const old = state.posts[earlier];
    if (!old || old.id === post.id) continue;
    await tidy(`unpinning the ${KIND_LABEL[earlier]} thread`, async () => {
      const prev = await reddit.getPostById(old.id as `t3_${string}`);
      if (prev.stickied) await prev.unsticky();
    });
  }
  const pin = {
    pre: config.stickyPreMatchThread,
    match: config.stickyMatchThread,
    post: config.stickyPostMatchThread,
  }[kind];
  if (pin) await tidy('pinning', () => post.sticky());
  // No later thread takes over this pin, so it comes off on a timer.
  if (pin && kind === 'post') {
    await tidy('scheduling the unpin', () =>
      scheduleUnpin(post.id, new Date(Date.now() + UNPIN_AFTER))
    );
  }

  await log(`${label}: posted ${url}${opts.manual ? ' (manual)' : ''}`);
  return { ok: true, message: `Posted ${label}`, url };
}

/**
 * Queues a timed unpin. Kept apart from the fixture's own jobs, so re-planning
 * the fixture can't cancel it. `goes` = failed tries so far.
 */
const scheduleUnpin = (postId: string, runAt: Date, goes = 0) =>
  scheduler.runJob({ name: 'unpin-thread', runAt, data: { postId, goes } });

/** Takes the pin off a thread, if it still has one. Tries again later if Reddit fails. */
export async function unpinThread(postId: string, goes = 0): Promise<void> {
  try {
    const post = await reddit.getPostById(postId as `t3_${string}`);
    if (!post.stickied) return;
    await post.unsticky();
    await log(`Unpinned "${post.title}"`);
  } catch (err) {
    const delay = UNPIN_RETRY_DELAYS[goes];
    await log(`Unpinning ${postId} FAILED: ${String(err)}${delay ? ' (trying again later)' : ''}`);
    if (delay) await scheduleUnpin(postId, new Date(Date.now() + delay), goes + 1);
  }
}

/**
 * Full-time poller. Posts the post-match thread once ESPN marks the match
 * completed (FT, AET or pens); otherwise re-schedules itself.
 */
export async function pollForFullTime(eventId: string, token?: string): Promise<void> {
  const job = await startJob(eventId, 'poll', token);
  if (!job) return;
  const config = await getConfig();
  const { fixture } = job.state;

  const details = await getMatchDetails(eventId, fixture.leagueSlug).catch((err) => {
    console.warn('poll fetch failed', err);
    return undefined;
  });

  if (details?.completed) {
    // Skipped when this is a retry of just the post-match thread.
    if (!job.state.fullTimeDone) {
      await onFullTime(job.state, Number(details.homeScore || 0), Number(details.awayScore || 0));
      await updateState(eventId, (s) => {
        s.fullTimeDone = true;
      });
    }
    await postThread(eventId, 'post', { token });
    return;
  }
  if (details && isAbandoned(details.statusName)) {
    await finishJob(job);
    await log(`${fixtureName(fixture)}: ${details.statusName}, no post-match thread`);
    return;
  }
  if (details && !(await stillDue(job, details, config))) return;
  if (Date.now() > new Date(fixture.kickoff).getTime() + POLL_GIVE_UP_AFTER) {
    await finishJob(job);
    await log(`${fixtureName(fixture)}: no full time after 5h, gave up polling`);
    return;
  }
  // Not finished yet (or ESPN hiccup) — check again shortly.
  await finishJob(job, new Date(Date.now() + POLL_INTERVAL));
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
 * Live match-thread updater, every 30 seconds from kickoff to full time:
 * writes the live score block into a text match thread and comments new goals
 * and red cards. Does nothing for parts that are switched off.
 */
export async function liveUpdate(eventId: string, token?: string): Promise<void> {
  const job = await startJob(eventId, 'live', token);
  if (!job) return;
  const { state } = job;
  const config = await getConfig();
  const name = fixtureName(state.fixture);
  const thread = state.posts.match;

  const details = await getMatchDetails(eventId, state.fixture.leagueSlug).catch((err) => {
    console.warn('live fetch failed', err);
    return undefined;
  });
  const finished = Boolean(details?.completed || (details && isAbandoned(details.statusName)));
  if (details && !finished && !(await stillDue(job, details, config))) return;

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
          await updateState(eventId, (s) => {
            s.lastLiveBlock = block;
          });
        } catch (err) {
          console.warn('live edit failed', err);
        }
      }
    }

    // One comment per new goal / red card.
    if (post && config.goalComments) {
      for (const e of [...details.goals, ...details.redCards]) {
        // ESPN can list a goal before its scorer. Wait for the name: it is part of the key, so
        // commenting now would mean a second comment once it arrives.
        if (!e.players[0] && !finished) continue;
        const key = eventKey(e);
        const claimed = await claimComment(state, key).catch((err) => {
          console.warn('goal comment claim failed', err);
          return false;
        });
        if (!claimed) continue;
        try {
          await post.addComment({ text: eventComment(e, details) });
        } catch (err) {
          console.warn('goal comment failed', err);
          await releaseComment(eventId, key).catch(() => undefined);
        }
      }
    }
  }

  if (finished || Date.now() > new Date(state.fixture.kickoff).getTime() + POLL_GIVE_UP_AFTER) {
    await finishJob(job);
    if (!finished) await log(`${name}: live updates stopped (no full time after 5h)`);
    return;
  }
  await finishJob(job, new Date(Date.now() + LIVE_INTERVAL));
}

/**
 * Sends the "Remind Me" DM to everyone who asked, ~5 minutes before kickoff.
 * Links to the match thread when one exists.
 */
export async function sendReminders(eventId: string, token?: string): Promise<void> {
  const job = await startJob(eventId, 'remind', token);
  if (!job || job.state.remindersSent) return;
  const { state } = job;
  const name = fixtureName(state.fixture);

  // Don't announce a match that is off or has moved. If ESPN can't be reached, send anyway.
  const details = await getMatchDetails(eventId, state.fixture.leagueSlug).catch(() => undefined);
  if (details && isAbandoned(details.statusName)) {
    await finishJob(job);
    await log(`${name}: ${details.statusName}, no reminders sent`);
    return;
  }
  if (details && !(await stillDue(job, details, await getConfig()))) return;

  // Claimed before sending, so a crash or a second job can't DM the same people twice.
  const claimed = await claimReminders(eventId);
  await finishJob(job);
  if (!claimed) return;

  const users = await getReminderNames(eventId);
  const where = state.posts.match?.url ?? `https://www.reddit.com/r/${context.subredditName}`;
  let sent = 0;
  for (const to of users) {
    try {
      await reddit.sendPrivateMessage({
        to,
        subject: `Kickoff in 5 minutes: ${name}`,
        text: `${name} (${state.fixture.competition}) kicks off in about 5 minutes.

Follow along: ${where}

_You asked for this reminder on r/${context.subredditName}._`,
      });
      sent++;
    } catch (err) {
      console.warn('reminder DM failed', to, err);
    }
  }
  await log(`${name}: sent ${sent}/${users.length} kickoff reminder(s)`);
}
