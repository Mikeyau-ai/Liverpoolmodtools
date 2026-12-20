/** Whole match days run against in-memory Redis, scheduler, Reddit and ESPN (see testkit.ts). */
/* eslint-disable @typescript-eslint/no-floating-promises -- node:test registers tests; the returned promise is not needed */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG, saveConfig, type DashboardConfig } from './config.ts';
import { claimThread, getState, getTrackedStates } from './lifecycle.ts';
import {
  getLog,
  liveUpdate,
  pollForFullTime,
  postThread,
  runMatchdayCheck,
  sendReminders,
  unpinThread,
} from './matchday.ts';
import { fakeMatch, inWorld, jobList, type World } from './testkit.ts';

/** Two days before the default 31 Oct 15:00 kickoff. */
const START = '2026-10-29T18:00:00.000Z';
const ALL_JOBS = [
  'pre@2026-10-30T07:00',
  'match@2026-10-31T14:00',
  'remind@2026-10-31T14:55',
  'live@2026-10-31T15:00',
  'poll@2026-10-31T16:45',
];

/** Saves settings on top of the defaults. */
const settings = (over: Partial<DashboardConfig>) => saveConfig({ ...DEFAULT_CONFIG, ...over });

/** Moves the clock to the next queued job and runs it, as the scheduler would. */
async function runNext(w: World, kind?: string): Promise<string> {
  const jobs = [...w.jobs].sort((a, b) => a.runAt.getTime() - b.runAt.getTime());
  const job = kind ? jobs.find((j) => j.data.kind === kind) : jobs[0];
  assert.ok(job, `no ${kind ?? ''} job queued`);
  w.jobs.splice(w.jobs.indexOf(job), 1);
  if (job.runAt.getTime() > Date.now()) w.setNow(job.runAt.toISOString());
  const { eventId, kind: slot, token, postId, goes } = job.data;
  if (job.name === 'unpin-thread') {
    await unpinThread(postId!, goes);
    return job.name;
  }
  if (slot === 'poll') await pollForFullTime(eventId, token);
  else if (slot === 'remind') await sendReminders(eventId, token);
  else if (slot === 'live') await liveUpdate(eventId, token);
  else await postThread(eventId, slot as 'pre' | 'match', { token });
  return slot;
}

/** Two checks far enough apart for a changed kickoff to be believed. */
async function checkMove(w: World) {
  await runMatchdayCheck();
  w.setNow(new Date(Date.now() + 5 * 60_000).toISOString());
  await runMatchdayCheck();
}

test('a normal match day: every job queued once, each thread posted once', () =>
  inWorld(START, async (w) => {
    const m = fakeMatch();
    w.matches.push(m);
    await runMatchdayCheck();
    assert.deepEqual(jobList(w), ALL_JOBS);
    await runMatchdayCheck(); // running again adds nothing
    assert.deepEqual(jobList(w), ALL_JOBS);

    w.store.set('lfc:remind:1001', new Map([['fan', '1']]));
    await runNext(w, 'pre');
    await runNext(w, 'match');
    await runNext(w, 'remind');
    assert.deepEqual(w.dms.map((d) => d.to), ['fan']);

    m.state = 'in';
    await runNext(w, 'live');
    assert.match(w.posts[1]!.text, /LIVE/);
    await runNext(w, 'poll'); // not finished: checks again later
    assert.equal(w.posts.length, 2);

    Object.assign(m, { state: 'post', completed: true, status: 'STATUS_FULL_TIME' });
    m.home.score = '2';
    await runNext(w, 'poll');
    await runNext(w, 'live'); // final score, then the chain stops
    assert.deepEqual(jobList(w), ['unpin-thread@2026-10-31T22:46']);
    assert.deepEqual(
      w.posts.map((p) => p.title.split(':')[0]!.split(' |')[0]),
      ['Pre-Match Thread', 'Match Thread', 'Post-Match Thread']
    );
    assert.match(w.posts[1]!.text, /FULL TIME/);
    await runMatchdayCheck();
    assert.equal(w.posts.length, 3);
  }));

test('a kickoff moved inside the window re-times every job', () =>
  inWorld(START, async (w) => {
    const m = fakeMatch();
    w.matches.push(m);
    await runMatchdayCheck();
    m.kickoff = '2026-10-31T17:30:00.000Z';
    await checkMove(w);
    assert.deepEqual(jobList(w), [
      'pre@2026-10-30T07:00',
      'match@2026-10-31T16:30',
      'remind@2026-10-31T17:25',
      'live@2026-10-31T17:30',
      'poll@2026-10-31T19:15',
    ]);
  }));

test('a small kickoff move does not post the pre-match thread twice', () =>
  inWorld(START, async (w) => {
    const m = fakeMatch();
    w.matches.push(m);
    await runMatchdayCheck();
    await runNext(w, 'pre');
    m.kickoff = '2026-10-31T17:30:00.000Z';
    await checkMove(w);
    assert.equal(jobList(w).some((j) => j.startsWith('pre')), false);
    assert.equal(w.posts.length, 1);
  }));

test('a match already marked postponed gets no jobs', () =>
  inWorld(START, async (w) => {
    const m = fakeMatch();
    w.matches.push(m);
    await runMatchdayCheck();
    m.status = 'STATUS_POSTPONED';
    await runMatchdayCheck();
    assert.deepEqual(jobList(w), []);
  }));

test('a thread type switched off is skipped, but can be posted by hand', () =>
  inWorld(START, async (w) => {
    w.matches.push(fakeMatch());
    await runMatchdayCheck();
    const { men, women } = DEFAULT_CONFIG.teams;
    await settings({ teams: { men: { ...men, enabled: { ...men.enabled, pre: false } }, women } });
    await runNext(w, 'pre');
    assert.equal(w.posts.length, 0);
    assert.equal((await postThread('1001', 'pre', { manual: true })).ok, true);
    assert.equal((await postThread('1001', 'pre', { manual: true })).ok, false);
    assert.equal((await postThread('1001', 'pre', { manual: true, force: true })).ok, true);
    assert.equal(w.posts.length, 2);
  }));

test('goal comments: each goal once, across updates', () =>
  inWorld(START, async (w) => {
    await settings({ goalComments: true });
    const m = fakeMatch();
    w.matches.push(m);
    await runMatchdayCheck();
    await runNext(w, 'pre');
    await runNext(w, 'match');
    Object.assign(m, { state: 'in', goals: [{ minute: "10'", players: ['Salah'] }] });
    await runNext(w, 'live');
    await runNext(w, 'live');
    assert.equal(w.posts[1]!.comments.length, 1);
  }));

test('polling gives up five hours after kickoff', () =>
  inWorld(START, async (w) => {
    const m = fakeMatch();
    w.matches.push(m);
    await runMatchdayCheck();
    m.state = 'in';
    w.setNow('2026-10-31T20:01:00.000Z');
    await runNext(w, 'poll');
    await runNext(w, 'live');
    assert.equal(jobList(w).some((j) => /poll|live/.test(j)), false);
    assert.match((await getLog()).join('\n'), /gave up polling/);
    assert.equal((await getTrackedStates()).length, 1);
    assert.equal((await getState('1001'))?.jobs.poll, undefined);
  }));

// ---------------------------------------------------------------- things that go wrong on the day

test('called off after the last check: no threads and no reminders', () =>
  inWorld(START, async (w) => {
    const m = fakeMatch();
    w.matches.push(m);
    await runMatchdayCheck();
    await runNext(w, 'pre');
    w.store.set('lfc:remind:1001', new Map([['fan', '1']]));
    m.status = 'STATUS_POSTPONED';
    await runNext(w, 'match');
    await runNext(w, 'remind');
    assert.equal(w.posts.length, 1);
    assert.equal(w.dms.length, 0);
    // Back on: the next check queues what was held back.
    m.status = 'STATUS_SCHEDULED';
    w.setNow('2026-10-31T14:56:00.000Z');
    await runMatchdayCheck();
    assert.deepEqual(jobList(w).slice(0, 2), ['match@2026-10-31T14:57', 'remind@2026-10-31T14:57']);
  }));

test('moved weeks away: the next check drops the old jobs', () =>
  inWorld(START, async (w) => {
    const m = fakeMatch();
    w.matches.push(m);
    await runMatchdayCheck();
    m.kickoff = '2026-11-21T15:00:00.000Z';
    await checkMove(w);
    assert.deepEqual(jobList(w), []);
    w.setNow('2026-11-19T18:00:00.000Z');
    await runMatchdayCheck();
    assert.equal(jobList(w)[0], 'pre@2026-11-20T07:00');
    assert.equal(jobList(w).length, 5);
  }));

test('moved weeks away between checks: nothing goes out on the old day', () =>
  inWorld(START, async (w) => {
    const m = fakeMatch();
    w.matches.push(m);
    await runMatchdayCheck();
    w.store.set('lfc:remind:1001', new Map([['fan', '1']]));
    m.kickoff = '2026-11-21T15:00:00.000Z';
    while (w.jobs.length) await runNext(w);
    assert.equal(w.posts.length, 0);
    assert.equal(w.dms.length, 0);
    w.setNow('2026-11-19T18:00:00.000Z');
    await runMatchdayCheck();
    assert.equal(jobList(w).length, 5);
    await runNext(w, 'remind');
    assert.equal(w.dms.length, 1);
  }));

test('rearranged match: threads already used are posted again for the new date', () =>
  inWorld(START, async (w) => {
    const m = fakeMatch();
    w.matches.push(m);
    await runMatchdayCheck();
    await runNext(w, 'pre');
    m.kickoff = '2026-11-04T20:00:00.000Z';
    await checkMove(w);
    w.setNow('2026-11-02T18:00:00.000Z');
    await runMatchdayCheck();
    await runNext(w, 'pre');
    assert.equal(w.posts.length, 2);
  }));

test('rearranged months later, after the saved record has expired', () =>
  inWorld(START, async (w) => {
    const m = fakeMatch();
    w.matches.push(m);
    await runMatchdayCheck();
    await runNext(w, 'pre');
    m.status = 'STATUS_POSTPONED';
    await runMatchdayCheck();
    w.store.delete('lfc:fixture:1001');
    Object.assign(m, { status: 'STATUS_SCHEDULED', kickoff: '2027-02-10T20:00:00.000Z' });
    w.setNow('2027-02-08T18:00:00.000Z');
    await runMatchdayCheck();
    await runNext(w, 'pre');
    assert.equal(w.posts.length, 2);
  }));

test('a fixture list that lags behind the match page never double-posts', () =>
  inWorld(START, async (w) => {
    const m = fakeMatch();
    w.matches.push(m);
    await runMatchdayCheck();
    await runNext(w, 'pre');
    // The list says it moved; the match page (the fresher source) says it didn't.
    const lagging = { ...m, kickoff: '2026-11-21T15:00:00.000Z' };
    w.matches.unshift(lagging);
    m.listed = false;
    w.matches.reverse(); // the match page finds the real one first
    await runMatchdayCheck();
    assert.equal(jobList(w).length, 4);
    await runNext(w, 'match');
    assert.equal(w.posts.length, 2);
  }));

test('ESPN down when the match thread is due: retried within minutes', () =>
  inWorld(START, async (w) => {
    w.matches.push(fakeMatch());
    await runMatchdayCheck();
    await runNext(w, 'pre');
    w.espnDown = true;
    await runNext(w, 'match');
    assert.equal(w.posts.length, 1);
    w.espnDown = false;
    await runNext(w, 'match');
    assert.equal(w.posts.length, 2);
    assert.ok(Date.now() <= Date.parse('2026-10-31T14:05:00.000Z'));
  }));

test('retries stop after a few goes, and the next check starts again', () =>
  inWorld(START, async (w) => {
    w.matches.push(fakeMatch());
    await runMatchdayCheck();
    w.redditSubmit = 'fails';
    let goes = 0;
    while (w.jobs.some((j) => j.data.kind === 'pre')) {
      await runNext(w, 'pre');
      assert.ok(++goes < 10, 'never stops retrying');
    }
    assert.equal(goes, 8);
    w.redditSubmit = 'ok';
    await runMatchdayCheck();
    await runNext(w, 'pre');
    assert.equal(w.posts.length, 1);
  }));

test('Reddit creates the post but the reply is lost: the retry adopts it', () =>
  inWorld(START, async (w) => {
    w.matches.push(fakeMatch());
    await runMatchdayCheck();
    w.redditSubmit = 'lost';
    await runNext(w, 'pre');
    w.redditSubmit = 'ok';
    w.listingDown = true; // can't tell yet: must not risk a duplicate
    await runNext(w, 'pre');
    assert.equal(w.posts.length, 1);
    w.listingDown = false;
    await runNext(w, 'pre');
    assert.equal(w.posts.length, 1);
    assert.equal((await getState('1001'))?.posts.pre?.id, w.posts[0]!.id);
    assert.equal(w.jobs.some((j) => j.data.kind === 'pre'), false);
  }));

test('post-match thread: a failure at full time is retried', () =>
  inWorld(START, async (w) => {
    const m = fakeMatch();
    w.matches.push(m);
    await runMatchdayCheck();
    await runNext(w, 'pre');
    await runNext(w, 'match');
    Object.assign(m, { state: 'post', completed: true, status: 'STATUS_FULL_TIME' });
    w.redditSubmit = 'fails';
    await runNext(w, 'poll');
    w.redditSubmit = 'ok';
    await runNext(w, 'poll');
    assert.equal(w.posts.length, 3);
    assert.equal(w.jobs.some((j) => j.data.kind === 'poll'), false);
  }));

test('overlapping full-time poll and live update: one goal comment, one job chain each', () =>
  inWorld(START, async (w) => {
    await settings({ goalComments: true });
    const m = fakeMatch();
    w.matches.push(m);
    await runMatchdayCheck();
    await runNext(w, 'pre');
    await runNext(w, 'match');
    Object.assign(m, { state: 'in', goals: [{ minute: "88'", players: ['Salah'] }] });
    await runNext(w, 'remind');
    w.setNow('2026-10-31T16:45:00.000Z');
    w.onSummary = async () => void (await runNext(w, 'live'));
    await runNext(w, 'poll');
    await runNext(w, 'live');
    assert.equal(w.posts[1]!.comments.length, 1);
    await runMatchdayCheck();
    assert.deepEqual(jobList(w).map((j) => j.split('@')[0]).sort(), ['live', 'poll']);
  }));

test('an assist added later is not commented as a new goal', () =>
  inWorld(START, async (w) => {
    await settings({ goalComments: true });
    const m = fakeMatch();
    w.matches.push(m);
    await runMatchdayCheck();
    await runNext(w, 'pre');
    await runNext(w, 'match');
    Object.assign(m, { state: 'in', goals: [{ minute: "10'", players: ['Salah'] }] });
    await runNext(w, 'live');
    m.goals = [{ minute: "10'", players: ['Salah', 'Wirtz'] }];
    await runNext(w, 'live');
    assert.equal(w.posts[1]!.comments.length, 1);
  }));

test('a goal is commented once, when ESPN names the scorer, or at full time if it never does', () =>
  inWorld(START, async (w) => {
    await settings({ goalComments: true });
    const m = fakeMatch();
    w.matches.push(m);
    await runMatchdayCheck();
    await runNext(w, 'pre');
    await runNext(w, 'match');
    Object.assign(m, { state: 'in', goals: [{ minute: "10'", players: [] }] });
    await runNext(w, 'live');
    assert.equal(w.posts[1]!.comments.length, 0);
    m.goals = [{ minute: "10'", players: ['Salah'] }, { minute: "60'", players: [] }];
    await runNext(w, 'live');
    assert.equal(w.posts[1]!.comments.length, 1);
    Object.assign(m, { state: 'post', completed: true, status: 'STATUS_FULL_TIME' });
    await runNext(w, 'live');
    assert.equal(w.posts[1]!.comments.length, 2);
  }));

test('competition switched off: no threads, but picks are scored and reminders sent', () =>
  inWorld(START, async (w) => {
    const { men, women } = DEFAULT_CONFIG.teams;
    await settings({ scorePredictor: true, teams: { men: { ...men, competitionsOff: ['eng.1'] }, women } });
    const m = fakeMatch();
    w.matches.push(m);
    await runMatchdayCheck();
    assert.deepEqual(jobList(w), ['remind@2026-10-31T14:55', 'poll@2026-10-31T16:45']);
    w.store.set('lfc:remind:1001', new Map([['fan', '1']]));
    w.store.set('lfc:pick:1001', new Map([['t2_fan', '2-0']]));
    await runNext(w, 'remind');
    assert.equal(w.dms.length, 1);
    Object.assign(m, { state: 'post', completed: true, status: 'STATUS_FULL_TIME' });
    m.home.score = '2';
    await runNext(w, 'poll');
    assert.equal((w.store.get('lfc:pick:1001:pts') as Map<string, string>).get('t2_fan'), '3');
    assert.equal(w.posts.length, 0);
    assert.equal(w.jobs.length, 0);
  }));

// ---------------------------------------------------------------- found in review

test('a kickoff that jumps a day and back does not post again', () =>
  inWorld(START, async (w) => {
    const m = fakeMatch();
    w.matches.push(m);
    await runMatchdayCheck();
    await runNext(w, 'pre');
    m.kickoff = '2026-11-01T15:00:00.000Z';
    await checkMove(w);
    m.kickoff = '2026-10-31T15:00:00.000Z';
    await checkMove(w);
    assert.equal(jobList(w).some((j) => j.startsWith('pre')), false);
    assert.equal((await postThread('1001', 'pre', { manual: true })).ok, false);
    assert.equal(w.posts.length, 1);
  }));

test('a placeholder kickoff corrected on the same day does not post again', () =>
  inWorld(START, async (w) => {
    const m = fakeMatch({ kickoff: '2026-10-31T00:00:00.000Z' });
    w.matches.push(m);
    await runMatchdayCheck();
    await runNext(w, 'pre');
    m.kickoff = '2026-10-31T15:00:00.000Z';
    await checkMove(w);
    assert.equal(jobList(w).some((j) => j.startsWith('pre')), false);
  }));

test('two checks at once: the doubled jobs do nothing', () =>
  inWorld(START, async (w) => {
    const m = fakeMatch();
    w.matches.push(m);
    w.store.set('lfc:remind:1001', new Map([['fan', '1']]));
    await Promise.all([runMatchdayCheck(), runMatchdayCheck()]);
    await runNext(w, 'pre');
    await runNext(w, 'match');
    while (w.jobs.some((j) => j.data.kind === 'remind')) await runNext(w, 'remind');
    assert.equal(w.dms.length, 1);
    m.state = 'in';
    for (let i = 0; i < 6; i++) await runNext(w, 'live');
    assert.equal(w.jobs.filter((j) => j.data.kind === 'live').length, 1);
  }));

test('two reminder jobs overlapping send one DM', () =>
  inWorld(START, async (w) => {
    w.matches.push(fakeMatch());
    await runMatchdayCheck();
    w.store.set('lfc:remind:1001', new Map([['fan', '1']]));
    w.setNow('2026-10-31T14:55:00.000Z');
    w.onSummary = () => sendReminders('1001');
    await sendReminders('1001');
    assert.equal(w.dms.length, 1);
  }));

test('a lost post is found even if its title would now be different', () =>
  inWorld(START, async (w) => {
    w.matches.push(fakeMatch());
    await runMatchdayCheck();
    w.redditSubmit = 'lost';
    await runNext(w, 'pre');
    w.redditSubmit = 'ok';
    const { templates } = DEFAULT_CONFIG;
    await settings({ templates: { ...templates, pre: { ...templates.pre, title: 'New title' } } });
    await runNext(w, 'pre');
    assert.equal(w.posts.length, 1);
  }));

test('a mod can still post by hand when the recent-posts lookup is down', () =>
  inWorld(START, async (w) => {
    w.matches.push(fakeMatch());
    await runMatchdayCheck();
    w.redditSubmit = 'fails';
    await runNext(w, 'pre');
    w.redditSubmit = 'ok';
    w.listingDown = true;
    assert.equal((await postThread('1001', 'pre', { manual: true })).ok, true);
  }));

test('a post cut off half way is picked up again, not stuck or doubled', () =>
  inWorld(START, async (w) => {
    w.matches.push(fakeMatch());
    await runMatchdayCheck();
    // Devvit stops the run just after Reddit creates the post: nothing later is saved.
    w.setNow('2026-10-30T07:00:00.000Z');
    w.redditSubmit = 'hangs';
    const [job] = w.jobs.splice(w.jobs.findIndex((j) => j.data.kind === 'pre'), 1);
    void postThread('1001', 'pre', { token: job!.data.token });
    while (!w.posts.length) await new Promise((r) => setImmediate(r));
    w.redditSubmit = 'ok';
    assert.equal((await postThread('1001', 'pre', { manual: true })).ok, false); // may still be running
    w.setNow('2026-10-30T12:00:00.000Z');
    await runMatchdayCheck();
    await runNext(w, 'pre');
    assert.equal(w.posts.length, 1);
    assert.equal((await getState('1001'))?.posts.pre?.id, w.posts[0]!.id);
  }));

test('kickoff brought forward and already past: no late reminder', () =>
  inWorld(START, async (w) => {
    const m = fakeMatch();
    w.matches.push(m);
    await runMatchdayCheck();
    w.store.set('lfc:remind:1001', new Map([['fan', '1']]));
    Object.assign(m, { kickoff: '2026-10-31T12:00:00.000Z', state: 'post' });
    await runNext(w, 'match');
    await runNext(w, 'match'); // second look confirms it
    assert.equal(jobList(w).some((x) => /^(pre|match|remind)/.test(x)), false);
    assert.equal(w.posts.length, 0);
    assert.equal(w.dms.length, 0);
  }));

test('a 40-minute ESPN outage does not lose the match thread', () =>
  inWorld(START, async (w) => {
    w.matches.push(fakeMatch());
    await runMatchdayCheck();
    await runNext(w, 'pre');
    w.espnDown = true;
    while (Date.now() < Date.parse('2026-10-31T14:37:00.000Z')) await runNext(w, 'match');
    w.espnDown = false;
    await runNext(w, 'match');
    assert.equal(w.posts.length, 2);
  }));

test('a Redis error while commenting a goal does not stop live updates', () =>
  inWorld(START, async (w) => {
    await settings({ goalComments: true });
    const m = fakeMatch();
    w.matches.push(m);
    await runMatchdayCheck();
    await runNext(w, 'pre');
    await runNext(w, 'match');
    Object.assign(m, { state: 'in', goals: [{ minute: "10'", players: ['Salah'] }] });
    w.expireDown = true;
    await runNext(w, 'live');
    await runNext(w, 'live');
    assert.equal(w.posts[1]!.comments.length, 1);
  }));

// ---------------------------------------------------------------- found in second review

test('live and poll finishing together never lose each other\'s next job', async () => {
  for (let seed = 1; seed <= 150; seed++) {
    await inWorld(START, async (w) => {
      const m = fakeMatch();
      w.matches.push(m);
      await runMatchdayCheck();
      await runNext(w, 'pre');
      await runNext(w, 'match');
      await runNext(w, 'remind');
      m.state = 'in';
      w.setNow('2026-10-31T16:45:00.000Z');
      w.jitter = seed;
      await Promise.all([runNext(w, 'live'), runNext(w, 'poll')]);
      w.jitter = 0;
      const { tokens } = (await getState('1001'))!;
      for (const kind of ['live', 'poll'] as const) {
        const queued = w.jobs.filter((j) => j.data.kind === kind);
        assert.equal(queued.length, 1, `seed ${seed}`);
        assert.equal(tokens?.[kind], queued[0]!.data.token, `seed ${seed}: ${kind} orphaned`);
      }
    });
  }
});

test('a save that re-plans during a check always leaves a match job that will run', async () => {
  for (let seed = 1; seed <= 150; seed++) {
    await inWorld(START, async (w) => {
      w.matches.push(fakeMatch());
      await runMatchdayCheck();
      w.jitter = seed;
      await Promise.all([runMatchdayCheck(), runMatchdayCheck(true)]);
      w.jitter = 0;
      const token = (await getState('1001'))!.tokens?.match;
      const runs = w.jobs.filter((j) => j.data.kind === 'match' && (!token || j.data.token === token));
      assert.ok(runs.length >= 1, `seed ${seed}`);
    });
  }
});

test('a wrong date from ESPN during the match changes nothing', () =>
  inWorld(START, async (w) => {
    const m = fakeMatch();
    w.matches.push(m);
    await runMatchdayCheck();
    for (const kind of ['pre', 'match', 'remind']) await runNext(w, kind);
    Object.assign(m, { state: 'in', kickoff: '2026-11-01T15:00:00.000Z' });
    await runNext(w, 'live');
    await runNext(w, 'poll');
    await runMatchdayCheck();
    m.kickoff = '2026-10-31T15:00:00.000Z';
    await checkMove(w);
    Object.assign(m, { state: 'post', completed: true, status: 'STATUS_FULL_TIME' });
    while (w.jobs.length) await runNext(w);
    assert.equal(w.posts.length, 3);
  }));

test('a date that goes wrong and comes back after kickoff does not post again', () =>
  inWorld(START, async (w) => {
    const m = fakeMatch();
    w.matches.push(m);
    await runMatchdayCheck();
    for (const kind of ['pre', 'match']) await runNext(w, kind);
    m.kickoff = '2026-11-01T15:00:00.000Z';
    await checkMove(w);
    Object.assign(m, { state: 'in', kickoff: '2026-10-31T15:00:00.000Z' });
    w.setNow('2026-10-31T15:40:00.000Z');
    await checkMove(w);
    // Any leftover Sunday job must do nothing.
    while (w.jobs.some((x) => /^(pre|match)/.test(x.data.kind))) {
      await runNext(w, w.jobs.find((x) => /^(pre|match)/.test(x.data.kind))!.data.kind);
    }
    assert.equal(w.posts.length, 2);
    assert.equal((await getState('1001'))?.posts.match?.id, w.posts[1]!.id);
  }));

test('Saturday, Sunday, Saturday: noticed by the Sunday job itself', () =>
  inWorld(START, async (w) => {
    const m = fakeMatch();
    w.matches.push(m);
    await runMatchdayCheck();
    await runNext(w, 'pre');
    m.kickoff = '2026-11-01T15:00:00.000Z';
    await checkMove(w);
    m.kickoff = '2026-10-31T15:00:00.000Z';
    await runNext(w, 'pre');
    await runNext(w, 'pre'); // second look confirms it
    assert.equal(w.posts.length, 1);
    assert.equal(jobList(w).some((j) => j.startsWith('pre')), false);
    assert.equal((await postThread('1001', 'pre', { manual: true })).ok, false);
  }));

test('small moves across midnight and back count as the same match day', () =>
  inWorld('2026-10-29T18:00:00.000Z', async (w) => {
    const m = fakeMatch({ kickoff: '2026-10-31T17:30:00.000Z' });
    w.matches.push(m);
    await runMatchdayCheck();
    await runNext(w, 'pre');
    for (const kickoff of ['2026-11-01T00:00:00.000Z', '2026-10-31T12:00:00.000Z']) {
      m.kickoff = kickoff;
      await checkMove(w);
    }
    assert.equal(jobList(w).some((j) => j.startsWith('pre')), false);
  }));

test('a reminder job that runs a few minutes late still sends', () =>
  inWorld(START, async (w) => {
    w.matches.push(fakeMatch());
    await runMatchdayCheck();
    w.store.set('lfc:remind:1001', new Map([['fan', '1']]));
    w.setNow('2026-10-31T15:01:00.000Z');
    await runNext(w, 'remind');
    assert.equal(w.dms.length, 1);
  }));

test('two runs taking over the same cut-off post: only one gets it', () =>
  inWorld(START, async (w) => {
    w.matches.push(fakeMatch());
    await runMatchdayCheck();
    const stale = `pending:${new Date(Date.now() - 3_600_000).toISOString()}`;
    for (let seed = 1; seed <= 50; seed++) {
      w.store.set('lfc:posted:1001', new Map([['pre', stale]]));
      w.jitter = seed;
      const won = await Promise.all([claimThread('1001', 'pre'), claimThread('1001', 'pre')]);
      w.jitter = 0;
      assert.equal(won.filter(Boolean).length, 1, `seed ${seed}`);
    }
  }));

/** Puts the world in the state 0.0.8 leaves once the pre-match thread is up. Returns that thread. */
function loadOldState(w: World) {
  const old = (id: string, name: string, kind: string, at: string) => {
    w.jobs.push({ id, name, runAt: new Date(at), data: { eventId: '1001', kind } });
    return [kind, id, at] as const;
  };
  const jobs = [
    old('o1', 'post-thread', 'match', '2026-10-31T14:00:00.000Z'),
    old('o2', 'send-reminders', 'remind', '2026-10-31T14:55:00.000Z'),
    old('o3', 'live-update', 'live', '2026-10-31T15:00:00.000Z'),
    old('o4', 'post-match-poll', 'poll', '2026-10-31T16:45:00.000Z'),
  ];
  const pre = { id: 't3_old', url: 'https://www.reddit.com/r/test/t3_old', interactive: true };
  const fixture = {
    eventId: '1001', team: 'men', leagueSlug: 'eng.1', competition: 'Premier League',
    kickoff: '2026-10-31T15:00:00.000Z', home: 'Liverpool', away: 'Chelsea', venue: '', statusName: 'STATUS_SCHEDULED',
  };
  w.store.set('lfc:match:1001', JSON.stringify({
    fixture,
    jobs: Object.fromEntries(jobs.map(([k, id]) => [k, id])),
    runAt: Object.fromEntries(jobs.map(([k, , at]) => [k, at])),
    posts: { pre },
  }));
  w.store.set('lfc:posted:1001', new Map([['pre', 't3_old']]));
  w.store.set('lfc:tracked', new Map([['1001', '2026-10-31T15:00:00.000Z']]));
  return pre;
}

test('updating from 0.0.8 mid-week: saved state and queued jobs carry on', () =>
  inWorld('2026-10-30T18:00:00.000Z', async (w) => {
    const m = fakeMatch();
    w.matches.push(m);
    const pre = loadOldState(w);
    await runMatchdayCheck();
    assert.equal(w.jobs.length, 4);
    assert.deepEqual((await getState('1001'))?.posts.pre, pre);
    while (Date.now() < Date.parse('2026-10-31T16:45:00.000Z')) {
      if (Date.now() >= Date.parse('2026-10-31T14:59:00.000Z')) m.state = 'in';
      await runNext(w);
    }
    Object.assign(m, { state: 'post', completed: true, status: 'STATUS_FULL_TIME' });
    while (w.jobs.length) await runNext(w);
    assert.equal(w.posts.length, 2); // match and post-match; pre-match was already up
  }));

// ---------------------------------------------------------------- found in third review

for (const wrong of ['2026-10-30T15:00:00.000Z', '2026-10-31T00:00:00.000Z', '2026-10-31T11:00:00.000Z']) {
  for (const when of ['match', 'live', 'poll', 'check']) {
    test(`ESPN briefly showing a kickoff of ${wrong} (seen by ${when}) loses no thread`, () =>
      inWorld(START, async (w) => {
        const m = fakeMatch();
        w.matches.push(m);
        await runMatchdayCheck();
        const began = () => Date.now() >= Date.parse('2026-10-31T15:00:00.000Z');
        const glitch = async (run: () => Promise<unknown>) => {
          m.kickoff = wrong;
          await run();
          m.kickoff = '2026-10-31T15:00:00.000Z';
        };
        let done = false;
        while (w.jobs.length) {
          const next = [...w.jobs].sort((a, b) => a.runAt.getTime() - b.runAt.getTime())[0]!;
          if (next.runAt.getTime() >= Date.parse('2026-10-31T15:00:00.000Z')) m.state = 'in';
          if (next.runAt.getTime() >= Date.parse('2026-10-31T16:55:00.000Z')) {
            Object.assign(m, { state: 'post', completed: true, status: 'STATUS_FULL_TIME' });
          }
          if (!done && next.data.kind === when) {
            done = true;
            await glitch(() => runNext(w, when));
          } else await runNext(w, next.data.kind);
          if (!done && when === 'check' && began()) {
            done = true;
            await glitch(() => runMatchdayCheck());
          }
        }
        assert.ok(done);
        assert.equal(w.posts.length, 3);
      }));
  }
}

test('updating from 0.0.8 mid-match: first jobs overlapping keep both chains', async () => {
  for (let seed = 1; seed <= 150; seed++) {
    await inWorld('2026-10-31T16:45:00.000Z', async (w) => {
      w.matches.push(fakeMatch({ state: 'in' }));
      loadOldState(w);
      w.jobs = w.jobs.filter((j) => ['live', 'poll'].includes(j.data.kind));
      w.jitter = seed;
      await Promise.all([runNext(w, 'live'), runNext(w, 'poll'), getState('1001')]);
      w.jitter = 0;
      assert.deepEqual(w.jobs.map((j) => j.data.kind).sort(), ['live', 'poll'], `seed ${seed}`);
    });
  }
});

// ---------------------------------------------------------------- found in fourth review

const KICKOFF = Date.parse('2026-10-31T15:00:00.000Z');

/** Plays a whole match day, checks every 6 hours included, with ESPN's kickoff wrong for a while. */
async function playWithWrongKickoff(w: World, offset: number, from: number, minutes: number) {
  const m = fakeMatch();
  w.matches.push(m);
  w.store.set('lfc:remind:1001', new Map([['fan', '1']]));
  const at = (min: number) => KICKOFF + min * 60_000;
  const events: [number, () => unknown][] = [
    [at(from), () => (m.kickoff = new Date(at(offset)).toISOString())],
    [at(from + minutes), () => (m.kickoff = new Date(KICKOFF).toISOString())],
    [at(0), () => (m.state = 'in')],
    [at(114), () => Object.assign(m, { state: 'post', completed: true, status: 'STATUS_FULL_TIME' })],
  ];
  for (let t = Date.parse(START); t < at(1440); t += 6 * 3_600_000) events.push([t, () => runMatchdayCheck()]);
  for (const [time, go] of events.sort((a, b) => a[0] - b[0])) {
    while (w.jobs.some((j) => j.runAt.getTime() < time)) await runNext(w);
    w.setNow(new Date(Math.max(time, Date.now())).toISOString());
    await go();
  }
}

for (const offset of [-1440, -360, -180, -60, 30, 60, 180, 360, 720, 1440, 10080]) {
  test(`ESPN wrong by ${offset} minutes for a moment: one of each thread and one DM`, async () => {
    // Seen by: a 6-hourly check, the match job, the reminder, early live updates, the full-time poll.
    for (const from of [-181, -61, -6, 21, 104]) {
      await inWorld(START, async (w) => {
        await playWithWrongKickoff(w, offset, from, 3);
        assert.equal(w.posts.length, 3, `seen at ${from}: ${w.posts.map((p) => p.title).join(' / ')}`);
        assert.equal(w.dms.length, 1, `DMs, seen at ${from}`);
      });
    }
  });
}

test('a real late postponement is believed within minutes', () =>
  inWorld(START, async (w) => {
    const m = fakeMatch();
    w.matches.push(m);
    await runMatchdayCheck();
    await runNext(w, 'pre');
    w.setNow('2026-10-31T12:00:00.000Z');
    m.kickoff = '2026-10-31T19:00:00.000Z';
    await runMatchdayCheck();
    await runNext(w);
    assert.ok(Date.now() <= Date.parse('2026-10-31T12:05:00.000Z'));
    assert.ok(jobList(w).includes('match@2026-10-31T18:00'));
    assert.equal(w.posts.length, 1);
  }));

// ---------------------------------------------------------------- pinning

/** Plays a match through to the post-match thread, calling `after` once each thread is up. */
async function playThreads(w: World, after: (kind: string) => void) {
  const m = fakeMatch();
  w.matches.push(m);
  await runMatchdayCheck();
  await runNext(w, 'pre');
  after('pre');
  await runNext(w, 'match');
  after('match');
  Object.assign(m, { state: 'post', completed: true, status: 'STATUS_FULL_TIME' });
  await runNext(w, 'poll');
  after('post');
}

test("the pin moves from thread to thread and leaves the mods' own pin alone", () =>
  inWorld(START, async (w) => {
    w.pins = ['mods-post'];
    await playThreads(w, (kind) =>
      assert.deepEqual(w.pins, ['mods-post', w.posts.at(-1)!.id], `after ${kind}`)
    );
    assert.equal(w.posts.length, 3);
  }));

test('a pre-match thread pinned by hand is swapped out too', () =>
  inWorld(START, async (w) => {
    await settings({ stickyPreMatchThread: false });
    await playThreads(w, (kind) => {
      if (kind !== 'pre') return assert.deepEqual(w.pins, [w.posts.at(-1)!.id], `after ${kind}`);
      assert.deepEqual(w.pins, []);
      w.pins = [w.posts[0]!.id]; // a mod pins it
    });
  }));

test('unpinning switched off leaves earlier threads pinned', () =>
  inWorld(START, async (w) => {
    await settings({ unstickyPrevious: false, stickyPostMatchThread: false });
    await playThreads(w, () => undefined);
    assert.deepEqual(w.pins, [w.posts[0]!.id, w.posts[1]!.id]);
  }));

test('failing to unpin does not stop the new thread being pinned', () =>
  inWorld(START, async (w) => {
    w.unpinDown = true;
    w.matches.push(fakeMatch());
    await runMatchdayCheck();
    await runNext(w, 'pre');
    await runNext(w, 'match');
    assert.deepEqual(w.pins, [w.posts[0]!.id, w.posts[1]!.id]);
    assert.ok((await getLog()).some((l) => /unpin/i.test(JSON.stringify(l))));
  }));

test('the post-match thread is unpinned 6 hours after it goes up', () =>
  inWorld(START, async (w) => {
    w.pins = ['mods-post'];
    await playThreads(w, () => undefined);
    const up = w.posts.at(-1)!;
    await runMatchdayCheck(true); // re-planning the fixture must not lose the unpin
    w.jobs = w.jobs.filter((j) => j.name === 'unpin-thread');
    assert.equal(w.jobs.length, 1);
    assert.deepEqual(w.pins, ['mods-post', up.id]);
    await runNext(w);
    assert.equal(Date.now() - up.at, 6 * 3_600_000);
    assert.deepEqual(w.pins, ['mods-post']);
    assert.deepEqual(w.jobs, []);
  }));

test('a timed unpin that fails is tried again, then gives up', () =>
  inWorld(START, async (w) => {
    await playThreads(w, () => undefined);
    w.jobs = w.jobs.filter((j) => j.name === 'unpin-thread');
    w.unpinDown = true;
    await runNext(w);
    w.unpinDown = false;
    await runNext(w);
    assert.deepEqual(w.pins, []);

    w.pins = [w.posts.at(-1)!.id];
    w.unpinDown = true;
    await unpinThread(w.pins[0]!);
    while (w.jobs.length) await runNext(w);
    assert.equal(w.pins.length, 1);
  }));

test('no timed unpin when the app does not pin the post-match thread', () =>
  inWorld(START, async (w) => {
    await settings({ stickyPostMatchThread: false });
    await playThreads(w, () => undefined);
    assert.ok(!w.jobs.some((j) => j.name === 'unpin-thread'));
  }));

test('posting again moves the pin to the replacement', () =>
  inWorld(START, async (w) => {
    w.matches.push(fakeMatch());
    await runMatchdayCheck();
    await runNext(w, 'pre');
    await postThread('1001', 'pre', { manual: true, force: true });
    assert.deepEqual(w.pins, [w.posts[1]!.id]);
  }));
