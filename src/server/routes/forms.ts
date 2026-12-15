import { Hono } from 'hono';
import type { UiResponse } from '@devvit/web/shared';
import {
  COMPETITIONS,
  DEFAULT_CONFIG,
  getConfig,
  saveConfig,
  type DashboardConfig,
} from '../core/config.ts';
import {
  ACTION_LABEL,
  saveFilterConfig,
  type FilterAction,
} from '../core/filter.ts';
import type { Team } from '../core/espn.ts';
import { log, postThread, runMatchdayCheck } from '../core/matchday.ts';
import { parseWordList } from '../core/wordfilter.ts';
import { compField, MOD_TOOLS } from './menu.ts';
import {
  DEFAULT_TEMPLATES,
  THREAD_KINDS,
  type ThreadKind,
} from '../core/templates.ts';

/** Form submit handlers (names map to `forms` in devvit.json). */
export const forms = new Hono();

const TEAMS: Team[] = ['men', 'women'];

/** Raw values posted by the dashboard form. */
type DashboardValues = Record<
  string,
  string | number | boolean | string[] | undefined
>;

/** Clamps a numeric form value, falling back when it is missing or invalid. */
const clamp = (v: unknown, min: number, max: number, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n)
    ? Math.min(max, Math.max(min, Math.round(n)))
    : fallback;
};

/** Saves the dashboard; re-plans pending jobs if any timing changed. */
forms.post('/dashboard-submit', async (c) => {
  const v = await c.req.json<DashboardValues>();
  const old = await getConfig();

  /** One side's switches, from fields prefixed `men` / `women` (see menu.ts teamGroup). */
  const team = (t: Team) => ({
    on: Boolean(v[`${t}On`]),
    enabled: {
      pre: Boolean(v[`${t}PreEnabled`]),
      match: Boolean(v[`${t}MatchEnabled`]),
      post: Boolean(v[`${t}PostEnabled`]),
    },
    competitionsOff: [...Object.keys(COMPETITIONS[t]), 'other'].filter(
      (key) => !v[compField(t, key)]
    ),
  });
  // Selects post an array of chosen values.
  const timing = Array.isArray(v.preMatchTiming) ? v.preMatchTiming[0] : undefined;

  const next: DashboardConfig = {
    teams: { men: team('men'), women: team('women') },
    preMatchTiming: timing === 'dayBefore' ? 'dayBefore' : 'hours',
    preMatchHoursBefore: clamp(
      v.preMatchHoursBefore,
      1,
      36,
      DEFAULT_CONFIG.preMatchHoursBefore
    ),
    preMatchDayBeforeHour: clamp(
      v.preMatchDayBeforeHour,
      0,
      23,
      DEFAULT_CONFIG.preMatchDayBeforeHour
    ),
    matchMinutesBefore: clamp(
      v.matchMinutesBefore,
      0,
      240,
      DEFAULT_CONFIG.matchMinutesBefore
    ),
    postMatchPollStartMinutes: clamp(
      v.postMatchPollStartMinutes,
      90,
      180,
      DEFAULT_CONFIG.postMatchPollStartMinutes
    ),
    stickyMatchThread: Boolean(v.stickyMatchThread),
    matchThreadSortNew: Boolean(v.matchThreadSortNew),
    stickyPostMatchThread: Boolean(v.stickyPostMatchThread),
    unstickyPrevious: Boolean(v.unstickyPrevious),
    interactiveMatchThread: Boolean(v.interactiveMatchThread),
    interactivePreMatchThread: Boolean(v.interactivePreMatchThread),
    interactivePostMatchThread: Boolean(v.interactivePostMatchThread),
    liveThreadUpdates: Boolean(v.liveThreadUpdates),
    goalComments: Boolean(v.goalComments),
    lockMatchThreadAtFullTime: Boolean(v.lockMatchThreadAtFullTime),
    communityRatings: Boolean(v.communityRatings),
    scorePredictor: Boolean(v.scorePredictor),
    leagueTable: Boolean(v.leagueTable),
    // Templates are edited on their own screen (see /templates-submit).
    templates: old.templates,
  };
  await saveConfig(next);

  // Note which toggles flipped so the activity log shows who-changed-what context.
  const flipped = TEAMS.flatMap((t) => {
    const [o, n] = [old.teams[t], next.teams[t]];
    const sides = o.on !== n.on ? [`${t}=${n.on ? 'ON' : 'OFF'}`] : [];
    const kinds = THREAD_KINDS.filter((k: ThreadKind) => o.enabled[k] !== n.enabled[k]).map(
      (k) => `${t} ${k}=${n.enabled[k] ? 'ON' : 'OFF'}`
    );
    const comps = [...Object.keys(COMPETITIONS[t]), 'other']
      .filter((key) => o.competitionsOff.includes(key) !== n.competitionsOff.includes(key))
      .map((key) => `${t} ${key}=${n.competitionsOff.includes(key) ? 'OFF' : 'ON'}`);
    return [...sides, ...kinds, ...comps];
  }).join(', ');
  await log(`Dashboard saved${flipped ? ` (${flipped})` : ''}`);

  const timingChanged =
    old.preMatchTiming !== next.preMatchTiming ||
    old.preMatchDayBeforeHour !== next.preMatchDayBeforeHour ||
    old.preMatchHoursBefore !== next.preMatchHoursBefore ||
    old.matchMinutesBefore !== next.matchMinutesBefore ||
    old.postMatchPollStartMinutes !== next.postMatchPollStartMinutes;
  // Live updates/goal comments just switched on: schedule the live job for today's match now.
  const liveTurnedOn =
    !(old.liveThreadUpdates || old.goalComments) &&
    (next.liveThreadUpdates || next.goalComments);
  // A side just switched on: find its fixtures now rather than at the next 6-hourly check.
  // Same for a competition switched back on (its fixtures were never tracked while off).
  const teamTurnedOn = TEAMS.some(
    (t) =>
      (!old.teams[t].on && next.teams[t].on) ||
      old.teams[t].competitionsOff.some((key) => !next.teams[t].competitionsOff.includes(key))
  );
  if (timingChanged || liveTurnedOn || teamTurnedOn) {
    try {
      await runMatchdayCheck(timingChanged);
    } catch (err) {
      return c.json<UiResponse>(
        { showToast: `Saved, but rescheduling failed: ${String(err)}` },
        200
      );
    }
  }
  return c.json<UiResponse>(
    { showToast: timingChanged ? 'Saved and rescheduled' : 'Saved' },
    200
  );
});

/** Saves the post templates (or resets them to the originals). */
forms.post('/templates-submit', async (c) => {
  const v = await c.req.json<DashboardValues>();
  const config = await getConfig();
  const templates = v.resetTemplates
    ? DEFAULT_TEMPLATES
    : (Object.fromEntries(
        THREAD_KINDS.map((k) => [
          k,
          {
            title:
              String(v[`${k}Title`] ?? '').trim() || DEFAULT_TEMPLATES[k].title,
            body:
              String(v[`${k}Body`] ?? '').trim() || DEFAULT_TEMPLATES[k].body,
          },
        ])
      ) as DashboardConfig['templates']);
  await saveConfig({ ...config, templates });
  await log(
    v.resetTemplates
      ? 'Post templates reset to the originals'
      : 'Post templates saved'
  );
  return c.json<UiResponse>(
    { showToast: v.resetTemplates ? 'Templates reset' : 'Templates saved' },
    200
  );
});

/** Help screen's "Got it" button: nothing to save. */
forms.post('/help-submit', (c) => c.json<UiResponse>({}, 200));

/** "LFC Mod Tools" picker: opens whichever tool was chosen. */
forms.post('/mod-tools-submit', async (c) => {
  const v = await c.req.json<{ tool?: string[] }>();
  const tool = MOD_TOOLS[v.tool?.[0] ?? ''];
  if (!tool) return c.json<UiResponse>({ showToast: 'Pick a tool.' }, 200);
  return c.json<UiResponse>(await tool.run(), 200);
});

/** Manual post from the "Post a thread now" form. */
forms.post('/post-now-submit', async (c) => {
  const v = await c.req.json<{
    eventId?: string[];
    kind?: string[];
    force?: boolean;
  }>();
  const eventId = v.eventId?.[0];
  const kind = v.kind?.[0] as ThreadKind | undefined;
  if (!eventId || !kind || !THREAD_KINDS.includes(kind)) {
    return c.json<UiResponse>(
      { showToast: 'Pick a fixture and thread type.' },
      200
    );
  }
  const result = await postThread(eventId, kind, {
    manual: true,
    force: Boolean(v.force),
  });
  return c.json<UiResponse>(
    result.url
      ? { showToast: result.message, navigateTo: result.url }
      : { showToast: result.message },
    200
  );
});

/** Saves the banned-words filter. */
forms.post('/word-filter-submit', async (c) => {
  const v = await c.req.json<{
    enabled?: boolean;
    action?: string[];
    words?: string;
    checkPosts?: boolean;
    checkComments?: boolean;
    exemptMods?: boolean;
  }>();
  const action = (v.action?.[0] ?? 'filter') as FilterAction;
  const words = parseWordList(v.words ?? '');
  await saveFilterConfig({
    enabled: Boolean(v.enabled),
    action: action in ACTION_LABEL ? action : 'filter',
    words,
    checkPosts: Boolean(v.checkPosts),
    checkComments: Boolean(v.checkComments),
    exemptMods: Boolean(v.exemptMods),
  });
  await log(
    `Word filter saved: ${v.enabled ? 'ON' : 'OFF'}, ${words.length} word(s), action=${action}`
  );
  return c.json<UiResponse>(
    {
      showToast: `Word filter ${v.enabled ? 'ON' : 'OFF'} · ${words.length} word(s)`,
    },
    200
  );
});
