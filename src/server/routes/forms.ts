import { Hono } from 'hono';
import type { UiResponse } from '@devvit/web/shared';
import { getConfig, saveConfig, type DashboardConfig } from '../core/config.ts';
import {
  ACTION_LABEL,
  saveFilterConfig,
  type FilterAction,
} from '../core/filter.ts';
import { log, postThread, runMatchdayCheck } from '../core/matchday.ts';
import {
  parseSettings,
  replanNeeded,
  teamChanges,
  type FormValues,
} from '../core/settings.ts';
import { parseWordList } from '../core/wordfilter.ts';
import { MOD_TOOLS } from './menu.ts';
import {
  DEFAULT_TEMPLATES,
  THREAD_KINDS,
  type ThreadKind,
} from '../core/templates.ts';

/** Form submit handlers (names map to `forms` in devvit.json). */
export const forms = new Hono();

/** Saves the dashboard; re-plans pending jobs if any timing changed. */
forms.post('/dashboard-submit', async (c) => {
  const old = await getConfig();
  const next = parseSettings(await c.req.json<FormValues>(), old);
  await saveConfig(next);

  // Note which toggles flipped so the activity log shows who-changed-what context.
  const flipped = teamChanges(old, next);
  await log(`Dashboard saved${flipped ? ` (${flipped})` : ''}`);

  const plan = replanNeeded(old, next);
  if (plan !== 'none') {
    try {
      await runMatchdayCheck(plan === 'reschedule');
    } catch (err) {
      return c.json<UiResponse>(
        { showToast: `Saved, but rescheduling failed: ${String(err)}` },
        200
      );
    }
  }
  return c.json<UiResponse>(
    { showToast: plan === 'reschedule' ? 'Saved and rescheduled' : 'Saved' },
    200
  );
});

/** Saves the post templates (or resets them to the originals). */
forms.post('/templates-submit', async (c) => {
  const v = await c.req.json<FormValues>();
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
