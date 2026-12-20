/**
 * The dashboard's settings, each defined once: its form field, limits, wording
 * and how the saved form turns back into config. To add a setting, add it to
 * DashboardConfig and DEFAULT_CONFIG (config.ts) and to one section here.
 */
import type { FormField } from '@devvit/shared-types/shared/form.js';
import { COMPETITIONS, DEFAULT_CONFIG, type DashboardConfig, type TeamSettings } from './config.ts';
import type { Team } from './espn.ts';
import { THREAD_KINDS, type ThreadKind } from './templates.ts';

/** Raw values posted by a form, by field name. Selects post an array of chosen values. */
export type FormValues = Record<string, string | number | boolean | string[] | null | undefined>;

/** Config keys holding a given type of value. */
type KeysOf<T> = {
  [K in keyof DashboardConfig]: DashboardConfig[K] extends T ? K : never;
}[keyof DashboardConfig];

/** One setting. Its config key is also its form field name. */
type Setting =
  | { type: 'switch'; key: KeysOf<boolean>; label: string; helpText: string }
  | { type: 'number'; key: KeysOf<number>; label: string; helpText: string; min: number; max: number }
  | { type: 'preMatchTiming'; key: 'preMatchTiming'; label: string };

/** A numbered dashboard section. Sections 1-4 are the per-team switches (teamSections). */
type Section = { label: string; helpText?: string; settings: Setting[] };

/** "When to post" settings: changing any of these re-plans queued jobs. */
const TIMING: Setting[] = [
  { type: 'preMatchTiming', key: 'preMatchTiming', label: 'Pre-match thread: when' },
  {
    type: 'number',
    key: 'preMatchHoursBefore',
    label: 'Pre-match thread: hours before kick-off',
    helpText: 'Used with "hours before kick-off". Between 1 and 36. Default 24.',
    min: 1,
    max: 36,
  },
  {
    type: 'number',
    key: 'preMatchDayBeforeHour',
    label: 'Pre-match thread: hour of the day before (UK time, 0-23)',
    helpText:
      'Used with "a set time the day before". 7 = 7am UK time (GMT in winter, BST in summer). Default 7.',
    min: 0,
    max: 23,
  },
  {
    type: 'number',
    key: 'matchMinutesBefore',
    label: 'Match thread: minutes before kick-off',
    helpText: 'Between 0 and 240. Default 60, which is when lineups usually appear.',
    min: 0,
    max: 240,
  },
  {
    type: 'number',
    key: 'postMatchPollStartMinutes',
    label: 'Post-match: start checking for full time after (minutes)',
    helpText: 'Between 90 and 180. Default 105. It posts as soon as the match has finished.',
    min: 90,
    max: 180,
  },
];

const SECTIONS: Section[] = [
  {
    label: '5. When to post',
    helpText: "Usually fine as they are. Applies to both men's and women's matches.",
    settings: TIMING,
  },
  {
    label: '6. How the threads look',
    helpText:
      'An "interactive card" is the live match centre (crests, score, tabs). A "text post" is a normal post written from the templates (LFC Mod Tools → Post templates).',
    settings: [
      {
        type: 'switch',
        key: 'interactivePreMatchThread',
        label: 'Pre-match thread: interactive card',
        helpText: 'Countdown, Who wins? poll, Remind me, recent form. Off = text post.',
      },
      {
        type: 'switch',
        key: 'interactiveMatchThread',
        label: 'Match thread: interactive card',
        helpText:
          'Live score, match feed, stats, lineups. Off = text post (works everywhere, incl. old Reddit).',
      },
      {
        type: 'switch',
        key: 'interactivePostMatchThread',
        label: 'Post-match thread: interactive card',
        helpText: 'Final score, stats and Community Ratings. Off = text post.',
      },
    ],
  },
  {
    label: '7. Pinning and comment sort',
    settings: [
      {
        type: 'switch',
        key: 'stickyPreMatchThread',
        label: 'Pin (sticky) the pre-match thread',
        helpText: 'Keeps it at the top of the sub until the match thread goes up.',
      },
      {
        type: 'switch',
        key: 'stickyMatchThread',
        label: 'Pin (sticky) the match thread',
        helpText: 'Keeps it at the top of the sub during the game.',
      },
      {
        type: 'switch',
        key: 'matchThreadSortNew',
        label: 'Sort comments by New on all posts',
        helpText: 'Pre-match, match, post-match and scoreboard posts: newest comments show first.',
      },
      {
        type: 'switch',
        key: 'stickyPostMatchThread',
        label: 'Pin (sticky) the post-match thread',
        helpText: 'Keeps it at the top for 6 hours after it goes up, then unpins it.',
      },
      {
        type: 'switch',
        key: 'unstickyPrevious',
        label: 'Unpin the last thread when the next goes up',
        helpText: 'Pre-match makes way for match, then match for post-match. Your own pins are left alone.',
      },
    ],
  },
  {
    label: '8. During the match',
    settings: [
      {
        type: 'switch',
        key: 'liveThreadUpdates',
        label: 'Live score in the text match thread',
        helpText:
          'Every 30 seconds the app writes the score, goals and red cards at the top. Only for text match threads (cards are live already).',
      },
      {
        type: 'switch',
        key: 'goalComments',
        label: 'Comment each goal and red card',
        helpText: 'The app comments "GOAL! 34\' Salah" in the match thread as it happens.',
      },
      {
        type: 'switch',
        key: 'lockMatchThreadAtFullTime',
        label: 'Lock the match thread at full time',
        helpText: 'Moves the conversation to the post-match thread. Mods can still unlock it.',
      },
    ],
  },
  {
    label: '9. Fan features (in the match centre)',
    settings: [
      {
        type: 'switch',
        key: 'communityRatings',
        label: 'Community Ratings',
        helpText:
          "After full time, fans rate Liverpool's players 1–10 (once each). Shows the community average and the fans' Man of the Match.",
      },
      {
        type: 'switch',
        key: 'scorePredictor',
        label: 'Score predictor league',
        helpText:
          'Fans predict the exact score before kick-off. Exact score = 3 pts, right result = 1. A season-long table ranks the best predictors.',
      },
      {
        type: 'switch',
        key: 'leagueTable',
        label: 'League table tab',
        helpText:
          "Shows the competition's table (the Premier League or WSL table for cup games), with both teams highlighted.",
      },
    ],
  },
  {
    label: '10. Animations (in the match centre)',
    helpText: 'Short, and only seen by people who have the match open when it happens.',
    settings: [
      {
        type: 'switch',
        key: 'goalAnimations',
        label: 'Goals',
        helpText: 'A ball hits the net when either side scores. Bigger for a Liverpool goal.',
      },
      {
        type: 'switch',
        key: 'startEndAnimations',
        label: 'Match start and end',
        helpText:
          "The countdown spins into the score at kick-off. The winner's crest shows at full time, with confetti if it's Liverpool.",
      },
    ],
  },
];

const ALL_SETTINGS = SECTIONS.flatMap((s) => s.settings);

// ---------------------------------------------------------------- per-team switches

const TEAMS: Team[] = ['men', 'women'];

/** Wording for each thread type's switch. */
const THREAD_SWITCH: Record<ThreadKind, { label: string; helpText: string }> = {
  pre: {
    label: 'Post the PRE-MATCH thread',
    helpText: 'Goes up the day before (see section 5 for timings).',
  },
  match: {
    label: 'Post the MATCH thread',
    helpText: 'Goes up shortly before kick-off, with lineups once announced.',
  },
  post: {
    label: 'Post the POST-MATCH thread',
    helpText: 'Goes up a few minutes after the final whistle (waits for extra time and penalties).',
  },
};

/** Form field names for one side's switches (no dots, unlike ESPN's competition slugs). */
const field = {
  on: (t: Team) => `${t}On`,
  thread: (t: Team, k: ThreadKind) => `${t}${k[0]!.toUpperCase()}${k.slice(1)}Enabled`,
  competition: (t: Team, key: string) => `${t}Comp_${key.replace(/\W/g, '_')}`,
};

/** Every competition switch for a side: the listed ones, then the catch-all. */
const competitions = (t: Team): [string, string][] => [
  ...Object.entries(COMPETITIONS[t]),
  ['other', 'Other competitions (friendlies etc.)'],
];

/** A switch with a one-line, plain-English explanation underneath. */
export const toggle = (
  name: string,
  label: string,
  helpText: string,
  value: boolean
): FormField => ({
  type: 'boolean',
  name,
  label,
  helpText,
  defaultValue: value,
});

/**
 * One side's two dashboard sections: "threads" (master switch + the three
 * thread types) and "competitions", kept apart so neither is a wall of switches.
 */
function teamSections(
  config: DashboardConfig,
  team: Team,
  n: number,
  helpText: string
): FormField[] {
  const t = config.teams[team];
  const title = team === 'men' ? "Men's team" : "Women's team";
  const who = team === 'men' ? "men's" : "women's";
  const Who = `${who[0]!.toUpperCase()}${who.slice(1)}`;
  return [
    {
      type: 'group',
      label: `${n}. ${title}: which threads`,
      helpText,
      fields: [
        toggle(
          field.on(team),
          `Post threads for ${who} matches`,
          `Master switch. Off = nothing is posted for the ${who} team, whatever the switches below say.`,
          t.on
        ),
        ...THREAD_KINDS.map((k) =>
          toggle(
            field.thread(team, k),
            THREAD_SWITCH[k].label,
            THREAD_SWITCH[k].helpText,
            t.enabled[k]
          )
        ),
      ],
    },
    {
      type: 'group',
      label: `${n + 1}. ${title}: which competitions`,
      helpText: `Switch a competition off and its ${who} matches get no threads at all.`,
      fields: competitions(team).map(([key, name]) =>
        toggle(
          field.competition(team, key),
          name,
          key === 'other' ? 'Any competition not listed above.' : `${Who} ${name} matches.`,
          !t.competitionsOff.includes(key)
        )
      ),
    },
  ];
}

// ---------------------------------------------------------------- form <-> config

/** The form field for one setting, showing its current value. */
function settingField(s: Setting, config: DashboardConfig): FormField {
  switch (s.type) {
    case 'switch':
      return toggle(s.key, s.label, s.helpText, config[s.key]);
    case 'number':
      return {
        type: 'number',
        name: s.key,
        label: s.label,
        helpText: s.helpText,
        defaultValue: config[s.key],
      };
    case 'preMatchTiming':
      return {
        type: 'select',
        name: s.key,
        label: s.label,
        options: [
          { label: 'A number of hours before kick-off', value: 'hours' },
          { label: 'At a set time (UK) the day before', value: 'dayBefore' },
        ],
        defaultValue: [config.preMatchTiming],
        required: true,
      };
  }
}

/** The dashboard's numbered settings sections, filled in with the current config. */
export function settingsFields(config: DashboardConfig): FormField[] {
  return [
    ...teamSections(
      config,
      'men',
      1,
      "The app finds every men's match on ESPN and posts these by itself. Turn one off if something goes wrong; you can still post it by hand from LFC Mod Tools."
    ),
    ...teamSections(
      config,
      'women',
      3,
      "Same for Liverpool Women (WSL and cups). Titles say \"Liverpool Women\" so they can't be mixed up with men's threads."
    ),
    ...SECTIONS.map(
      (section): FormField => ({
        type: 'group',
        label: section.label,
        ...(section.helpText && { helpText: section.helpText }),
        fields: section.settings.map((s) => settingField(s, config)),
      })
    ),
  ];
}

/** A number box's value kept within limits; empty or invalid gives the default. */
function parseNumber(v: unknown, min: number, max: number, fallback: number): number {
  const n = v === '' || v === null ? NaN : Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
}

/** Turns a submitted dashboard form back into config. Templates (their own screen) are kept. */
export function parseSettings(v: FormValues, old: DashboardConfig): DashboardConfig {
  /** One side's switches. */
  const team = (t: Team): TeamSettings => ({
    on: Boolean(v[field.on(t)]),
    enabled: {
      pre: Boolean(v[field.thread(t, 'pre')]),
      match: Boolean(v[field.thread(t, 'match')]),
      post: Boolean(v[field.thread(t, 'post')]),
    },
    competitionsOff: competitions(t)
      .map(([key]) => key)
      .filter((key) => !v[field.competition(t, key)]),
  });
  const next: DashboardConfig = { ...old, teams: { men: team('men'), women: team('women') } };
  for (const s of ALL_SETTINGS) {
    const value = v[s.key];
    if (s.type === 'switch') next[s.key] = Boolean(value);
    else if (s.type === 'number') {
      next[s.key] = parseNumber(value, s.min, s.max, DEFAULT_CONFIG[s.key]);
    } else {
      const chosen = Array.isArray(value) ? value[0] : undefined;
      next.preMatchTiming = chosen === 'dayBefore' ? 'dayBefore' : 'hours';
    }
  }
  return next;
}

/** Which team switches flipped, for the activity log: "women=ON, men eng.fa=OFF". */
export function teamChanges(old: DashboardConfig, next: DashboardConfig): string {
  const onOff = (on: boolean) => (on ? 'ON' : 'OFF');
  return TEAMS.flatMap((t) => {
    const [o, n] = [old.teams[t], next.teams[t]];
    const kinds = THREAD_KINDS.filter((k) => o.enabled[k] !== n.enabled[k]);
    const comps = competitions(t)
      .map(([key]) => key)
      .filter((key) => o.competitionsOff.includes(key) !== n.competitionsOff.includes(key));
    return [
      ...(o.on !== n.on ? [`${t}=${onOff(n.on)}`] : []),
      ...kinds.map((k) => `${t} ${k}=${onOff(n.enabled[k])}`),
      ...comps.map((key) => `${t} ${key}=${onOff(!n.competitionsOff.includes(key))}`),
    ];
  }).join(', ');
}

/** What saving the dashboard means for queued jobs. */
export function replanNeeded(
  old: DashboardConfig,
  next: DashboardConfig
): 'reschedule' | 'check' | 'none' {
  if (TIMING.some((s) => old[s.key] !== next[s.key])) return 'reschedule';
  // Something just switched on may need jobs for a match today, so don't wait for the 6-hourly check.
  const turnedOn =
    (!(old.liveThreadUpdates || old.goalComments) &&
      (next.liveThreadUpdates || next.goalComments)) ||
    (!old.scorePredictor && next.scorePredictor) ||
    TEAMS.some(
      (t) =>
        (!old.teams[t].on && next.teams[t].on) ||
        old.teams[t].competitionsOff.some((key) => !next.teams[t].competitionsOff.includes(key))
    );
  return turnedOn ? 'check' : 'none';
}
