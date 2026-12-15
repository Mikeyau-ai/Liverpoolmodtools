/** Every dashboard setting must survive being shown in the form and saved again. */
/* eslint-disable @typescript-eslint/no-floating-promises -- node:test registers tests; the returned promise is not needed */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FormField } from '@devvit/shared-types/shared/form.js';
import { DEFAULT_CONFIG, type DashboardConfig } from './config.ts';
import { parseSettings, replanNeeded, settingsFields, type FormValues } from './settings.ts';

/** The fields inside the form's groups. */
const flat = (fields: FormField[]): FormField[] =>
  fields.flatMap((f) => (f.type === 'group' ? flat(f.fields) : [f]));

/** What the form would submit if nothing was changed. */
const submitted = (config: DashboardConfig): FormValues =>
  Object.fromEntries(
    flat(settingsFields(config)).map((f) => [
      (f as { name: string }).name,
      (f as { defaultValue?: string }).defaultValue,
    ])
  );

/** A config with every single setting different from its default. */
const opposite = (): DashboardConfig => {
  const next = structuredClone(DEFAULT_CONFIG) as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(next)) {
    if (typeof value === 'boolean') next[key] = !value;
    if (typeof value === 'number') next[key] = value + 1;
  }
  const config = next as unknown as DashboardConfig;
  config.preMatchTiming = 'hours';
  config.teams.men = {
    on: false,
    enabled: { pre: false, match: false, post: false },
    competitionsOff: ['eng.1', 'uefa.champions', 'uefa.europa', 'eng.fa', 'eng.league_cup', 'eng.charity', 'other'],
  };
  config.teams.women = {
    on: true,
    enabled: { pre: false, match: true, post: false },
    competitionsOff: ['uefa.wchampions', 'other'],
  };
  return config;
};

test('saving the dashboard unchanged keeps every setting', () => {
  assert.deepEqual(parseSettings(submitted(DEFAULT_CONFIG), opposite()), DEFAULT_CONFIG);
  assert.deepEqual(parseSettings(submitted(opposite()), DEFAULT_CONFIG), opposite());
});

test('number boxes: kept within limits, and empty means the default', () => {
  const save = (value: FormValues[string]) =>
    parseSettings({ ...submitted(opposite()), matchMinutesBefore: value }, DEFAULT_CONFIG)
      .matchMinutesBefore;
  assert.deepEqual(['', null, undefined, 'abc'].map(save), [60, 60, 60, 60]);
  assert.deepEqual([0, 999, -5, '30'].map(save), [0, 240, 0, 30]);
});

test('help text states the real default for each number box', () => {
  for (const f of flat(settingsFields(DEFAULT_CONFIG))) {
    if (f.type === 'number') assert.match(f.helpText ?? '', new RegExp(`Default ${f.defaultValue}\\b`));
  }
});

test('saving only re-plans jobs when it needs to', () => {
  const change = (over: Partial<DashboardConfig>) =>
    replanNeeded(DEFAULT_CONFIG, { ...DEFAULT_CONFIG, ...over });
  assert.equal(change({ stickyMatchThread: false }), 'none');
  assert.equal(change({ matchMinutesBefore: 45 }), 'reschedule');
  assert.equal(change({ scorePredictor: true }), 'check');
});
