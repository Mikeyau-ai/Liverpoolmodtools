/**
 * In-memory stand-ins for Redis, the scheduler, Reddit and ESPN, so tests can
 * run whole match days without touching anything real. Test use only.
 */
import { mock } from 'node:test';
import { reddit, redis, runWithContext, scheduler } from '@devvit/web/server';
import type { Context } from '@devvit/web/server';

/** A match as the fake ESPN reports it. Change fields mid-test to simulate news. */
export type FakeMatch = {
  id: string;
  kickoff: string;
  slug: string;
  status: string;
  state: string;
  completed: boolean;
  home: { id: string; name: string; score: string };
  away: { id: string; name: string; score: string };
  goals: { minute: string; players: string[] }[];
  /** False = missing from the team's fixture list (its own page still works). */
  listed: boolean;
};

/** One job waiting in the fake scheduler. */
export type FakeJob = { id: string; name: string; runAt: Date; data: { eventId: string; kind: string; token?: string; postId?: string; goes?: number } };

/** A Liverpool v Chelsea league match, with any fields overridden. */
export const fakeMatch = (over: Partial<FakeMatch> = {}): FakeMatch => ({
  id: '1001',
  kickoff: '2026-10-31T15:00:00.000Z',
  slug: 'eng.1',
  status: 'STATUS_SCHEDULED',
  state: 'pre',
  completed: false,
  home: { id: '364', name: 'Liverpool', score: '0' },
  away: { id: '363', name: 'Chelsea', score: '0' },
  goals: [],
  listed: true,
  ...over,
});

/** The fake world one test runs in. */
export type World = {
  matches: FakeMatch[];
  jobs: FakeJob[];
  /** Posts the app created, oldest first. */
  posts: { id: string; title: string; text: string; at: number; locked: boolean; comments: string[] }[];
  /** Ids pinned in the sub. Reddit has two slots; the fake refuses a third pin. */
  pins: string[];
  /** Set to make unpinning fail. */
  unpinDown: boolean;
  /** DMs sent. */
  dms: { to: string; text: string }[];
  store: Map<string, string | Map<string, string>>;
  /** Set to make ESPN requests fail. */
  espnDown: boolean;
  /** Runs just before ESPN answers a match-page request (to overlap two jobs). */
  onSummary: (() => Promise<void>) | undefined;
  /** Reddit creates the post but the reply is an error ('lost') or never comes ('hangs'). */
  redditSubmit: 'ok' | 'fails' | 'lost' | 'hangs';
  /** Set to make Redis expire calls fail. */
  expireDown: boolean;
  /** Set to make looking up recent posts fail. */
  listingDown: boolean;
  /** Non-zero: every Redis call takes a varying (but repeatable) time, seeded by this. */
  jitter: number;
  /** Moves the clock. */
  setNow: (iso: string) => void;
};

/** ESPN's fixture-list shape for one match. */
const feedEvent = (m: FakeMatch) => ({
  id: m.id,
  date: m.kickoff,
  league: { slug: m.slug, name: 'English Premier League' },
  competitions: [
    {
      status: { type: { name: m.status, state: m.state, completed: m.completed } },
      competitors: (['home', 'away'] as const).map((ha) => ({
        homeAway: ha,
        team: { id: m[ha].id, displayName: m[ha].name },
      })),
    },
  ],
});

/** ESPN's match-page shape for one match. */
const summary = (m: FakeMatch) => ({
  header: {
    league: { slug: m.slug, name: 'English Premier League' },
    competitions: [
      {
        date: m.kickoff,
        status: { type: { name: m.status, state: m.state, completed: m.completed, detail: m.state === 'in' ? "88'" : 'FT' } },
        competitors: (['home', 'away'] as const).map((ha) => ({
          homeAway: ha,
          score: m[ha].score,
          team: { id: m[ha].id, displayName: m[ha].name },
        })),
      },
    ],
  },
  keyEvents: m.goals.map((g) => ({
    scoringPlay: true,
    clock: { displayValue: g.minute },
    type: { text: 'Goal' },
    team: { id: m.home.id, displayName: m.home.name },
    participants: g.players.map((displayName) => ({ athlete: { displayName } })),
  })),
  rosters: [],
});

/**
 * Runs a test body inside a fresh fake world at the given time, and restores
 * everything afterwards.
 */
export async function inWorld(now: string, body: (w: World) => Promise<void>): Promise<void> {
  mock.timers.enable({ apis: ['Date'], now: Date.parse(now) });
  const w: World = {
    matches: [],
    jobs: [],
    posts: [],
    pins: [],
    unpinDown: false,
    dms: [],
    store: new Map(),
    espnDown: false,
    onSummary: undefined,
    redditSubmit: 'ok',
    expireDown: false,
    jitter: 0,
    listingDown: false,
    setNow: (iso) => mock.timers.setTime(Date.parse(iso)),
  };
  let nextId = 1;

  /** Gets (or creates) a hash in the fake Redis. */
  const hash = (key: string) => {
    let h = w.store.get(key);
    if (!(h instanceof Map)) w.store.set(key, (h = new Map()));
    return h;
  };
  const fakeRedis = {
    get: async (k: string) => w.store.get(k) as string | undefined,
    set: async (k: string, v: string) => (w.store.set(k, v), 'OK'),
    del: async (...keys: string[]) => keys.forEach((k) => w.store.delete(k)),
    expire: async () => {
      if (w.expireDown) throw new Error('Redis timeout');
    },
    hGet: async (k: string, f: string) => hash(k).get(f),
    hGetAll: async (k: string) => Object.fromEntries(hash(k)),
    hSet: async (k: string, fields: Record<string, string>) => {
      for (const [f, v] of Object.entries(fields)) hash(k).set(f, v);
      return 1;
    },
    hSetNX: async (k: string, f: string, v: string) => (hash(k).has(f) ? 0 : (hash(k).set(f, v), 1)),
    hDel: async (k: string, fields: string[]) => fields.filter((f) => hash(k).delete(f)).length,
    hIncrBy: async (k: string, f: string, n: number) => {
      const v = Number(hash(k).get(f) ?? 0) + n;
      hash(k).set(f, String(v));
      return v;
    },
    zIncrBy: async (k: string, member: string, n: number) => {
      const v = Number(hash(k).get(member) ?? 0) + n;
      hash(k).set(member, String(v));
      return v;
    },
  };

  /** Wraps a Redis call so it waits a pseudo-random number of ticks before and after acting. */
  const delayed =
    (fn: (...args: unknown[]) => Promise<unknown>) =>
    async (...args: unknown[]) => {
      const wait = async () => {
        if (!w.jitter) return;
        w.jitter = (w.jitter * 16807) % 2147483647;
        for (let i = w.jitter % 5; i > 0; i--) await new Promise((r) => setImmediate(r));
      };
      await wait();
      const result = await fn(...args);
      await wait();
      return result;
    };

  /** A Reddit post object backed by the fake world. */
  const postObject = (id: string) => {
    const p = w.posts.find((x) => x.id === id);
    if (!p) throw new Error(`no post ${id}`);
    return {
      id,
      title: p.title,
      subredditName: 'test',
      createdAt: new Date(p.at),
      permalink: `/r/test/${id}`,
      stickied: w.pins.includes(id),
      setSuggestedCommentSort: async () => undefined,
      sticky: async () => {
        if (w.pins.includes(id)) return;
        if (w.pins.length >= 2) throw new Error('no free pin slot');
        w.pins.push(id);
      },
      unsticky: async () => {
        if (w.unpinDown) throw new Error('Reddit 503');
        w.pins = w.pins.filter((x) => x !== id);
      },
      lock: async () => void (p.locked = true),
      edit: async ({ text }: { text: string }) => void (p.text = text),
      addComment: async ({ text }: { text: string }) => void p.comments.push(text),
    };
  };
  const submit = async (o: { title: string; text?: string; textFallback?: { text: string } }) => {
    if (w.redditSubmit === 'fails') throw new Error('Reddit 503');
    const id = `t3_p${nextId++}`;
    w.posts.push({ id, title: o.title, text: o.text ?? o.textFallback?.text ?? '', at: Date.now(), locked: false, comments: [] });
    if (w.redditSubmit === 'lost') throw new Error('Reddit timed out');
    if (w.redditSubmit === 'hangs') await new Promise(() => undefined);
    return postObject(id);
  };
  const fakeReddit = {
    submitPost: submit,
    submitCustomPost: submit,
    getPostById: async (id: string) => postObject(id),
    getAppUser: async () => ({ username: 'lfc-app' }),
    getPostsByUser: () => ({
      all: async () => {
        if (w.listingDown) throw new Error('Reddit 503');
        return w.posts.map((p) => postObject(p.id)).reverse();
      },
    }),
    sendPrivateMessage: async (m: { to: string; text: string }) => void w.dms.push(m),
  };
  const fakeScheduler = {
    runJob: async (j: Omit<FakeJob, 'id'>) => {
      const id = `job${nextId++}`;
      w.jobs.push({ ...j, id });
      return id;
    },
    cancelJob: async (id: string) => {
      const i = w.jobs.findIndex((j) => j.id === id);
      if (i < 0) throw new Error('no such job');
      w.jobs.splice(i, 1);
    },
  };
  const fakeFetch = async (input: unknown) => {
    const url = String(input);
    if (w.espnDown) return new Response('down', { status: 503 });
    const event = /summary\?event=(\w+)/.exec(url)?.[1];
    if (event) {
      const m = w.matches.find((x) => x.id === event);
      if (!m) return new Response('none', { status: 404 });
      // Snapshot first: the answer reflects when ESPN was asked.
      const answer = JSON.stringify(summary(m));
      const hook = w.onSummary;
      w.onSummary = undefined;
      await hook?.();
      return new Response(answer);
    }
    const team = /teams\/(\d+)\/schedule/.exec(url)?.[1];
    return new Response(
      JSON.stringify({
        events: w.matches.filter((m) => m.listed && (m.home.id === team || m.away.id === team)).map(feedEvent),
      })
    );
  };

  const mocks = [
    ...([[redis, fakeRedis], [reddit, fakeReddit], [scheduler, fakeScheduler]] as const).flatMap(([real, fake]) =>
      Object.entries(fake).map(([name, fn]) =>
        mock.method(real as never, name as never, (real === redis ? delayed(fn as never) : fn) as never)
      )
    ),
    mock.method(globalThis, 'fetch', fakeFetch as never),
    mock.method(console, 'log', () => undefined),
    mock.method(console, 'warn', () => undefined),
  ];
  try {
    await runWithContext({ subredditName: 'test' } as Context, () => body(w));
  } finally {
    mocks.forEach((m) => m.mock.restore());
    mock.timers.reset();
  }
}

/** Queued jobs as "kind@ISO minute", in time order. */
export const jobList = (w: World): string[] =>
  [...w.jobs]
    .sort((a, b) => a.runAt.getTime() - b.runAt.getTime())
    .map((j) => `${j.data.kind ?? j.name}@${j.runAt.toISOString().slice(0, 16)}`);
