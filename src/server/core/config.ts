/**
 * Dashboard configuration (toggles, timings, templates) stored in Redis so mods
 * can edit it from the "LFC Mod Dashboard" menu item.
 */
import { redis } from '@devvit/web/server';
import type { Team } from './espn.ts';
import {
  DEFAULT_TEMPLATES,
  type Template,
  type ThreadKind,
} from './templates.ts';

/** Per-side switches: the whole side on/off, each thread type, and competitions switched off. */
export type TeamSettings = {
  on: boolean;
  enabled: Record<ThreadKind, boolean>;
  /** ESPN league slugs (or `other`) whose matches get no threads. */
  competitionsOff: string[];
};

/**
 * Competitions with their own switch, per side (ESPN league slug -> label).
 * Anything not listed (friendlies, Club World Cup...) shares the `other` switch.
 */
export const COMPETITIONS: Record<Team, Record<string, string>> = {
  men: {
    'eng.1': 'Premier League',
    'uefa.champions': 'Champions League',
    'uefa.europa': 'Europa League',
    'eng.fa': 'FA Cup',
    'eng.league_cup': 'League Cup (Carabao Cup)',
    'eng.charity': 'Community Shield',
  },
  women: {
    'eng.w.1': "Women's Super League",
    'uefa.wchampions': "Women's Champions League",
    'eng.w.fa': "Women's FA Cup",
    'eng.w.league_cup': 'League Cup (WSL Players Cup)',
  },
};

/** The switch a competition falls under for a side: its own slug, or `other`. */
export const competitionKey = (team: Team, slug: string) =>
  slug in COMPETITIONS[team] ? slug : 'other';

/** True when threads are wanted for this side's matches in this competition. */
export const competitionOn = (settings: TeamSettings, team: Team, slug: string) =>
  !settings.competitionsOff.includes(competitionKey(team, slug));

/** Everything a mod can change from the dashboard. */
export type DashboardConfig = {
  teams: Record<Team, TeamSettings>;
  /** Pre-match timing: X hours before kickoff, or a fixed UK time the day before. */
  preMatchTiming: 'hours' | 'dayBefore';
  /** Hours before kickoff to post the pre-match thread (`hours` timing). */
  preMatchHoursBefore: number;
  /** UK hour (0–23) on the day before kickoff to post the pre-match thread (`dayBefore` timing). */
  preMatchDayBeforeHour: number;
  /** Minutes before kickoff to post the match thread. */
  matchMinutesBefore: number;
  /** Minutes after kickoff before we start polling for full time. */
  postMatchPollStartMinutes: number;
  stickyPreMatchThread: boolean;
  stickyMatchThread: boolean;
  stickyPostMatchThread: boolean;
  /** Set the suggested comment sort to "new" on every post the app makes (key predates that scope). */
  matchThreadSortNew: boolean;
  /** Unsticky the earlier thread when the next one goes up. */
  unstickyPrevious: boolean;
  /** Post the match thread as an interactive match centre instead of a text post. */
  interactiveMatchThread: boolean;
  /** Post the pre-match thread as an interactive card (countdown, poll, form) instead of a text post. */
  interactivePreMatchThread: boolean;
  /** Post the post-match thread as an interactive card (result, Community Ratings) instead of a text post. */
  interactivePostMatchThread: boolean;
  /** Edit the text match thread every couple of minutes with the live score, goals and red cards. */
  liveThreadUpdates: boolean;
  /** The app comments each goal and red card in the match thread. */
  goalComments: boolean;
  /** Lock the match thread at full time so talk moves to the post-match thread. */
  lockMatchThreadAtFullTime: boolean;
  /** Fans rate Liverpool's players 1–10 after full time; shows averages + Man of the Match. */
  communityRatings: boolean;
  /** Fans predict the exact score; points go into a season-long predictor table. */
  scorePredictor: boolean;
  /** Show the league table tab in the match centre. */
  leagueTable: boolean;
  /** Play a ball-in-the-net animation over the match centre when a goal goes in. */
  goalAnimations: boolean;
  /** Spin the countdown into the score at kick-off, and show the winner's crest at full time. */
  startEndAnimations: boolean;
  templates: Record<ThreadKind, Template>;
};

export const DEFAULT_CONFIG: DashboardConfig = {
  teams: {
    men: { on: true, enabled: { pre: true, match: true, post: true }, competitionsOff: [] },
    // Off by default so existing installs don't start posting women's threads unannounced.
    women: { on: false, enabled: { pre: true, match: true, post: true }, competitionsOff: [] },
  },
  preMatchTiming: 'dayBefore',
  preMatchHoursBefore: 24,
  preMatchDayBeforeHour: 7,
  matchMinutesBefore: 60,
  postMatchPollStartMinutes: 105,
  stickyPreMatchThread: true,
  stickyMatchThread: true,
  stickyPostMatchThread: true,
  matchThreadSortNew: true,
  unstickyPrevious: true,
  interactiveMatchThread: false,
  interactivePreMatchThread: true,
  interactivePostMatchThread: true,
  liveThreadUpdates: true,
  goalComments: false,
  lockMatchThreadAtFullTime: false,
  communityRatings: true,
  scorePredictor: false,
  leagueTable: true,
  goalAnimations: true,
  startEndAnimations: true,
  templates: DEFAULT_TEMPLATES,
};

const CONFIG_KEY = 'lfc:config';

/**
 * Loads config, filling any missing fields from defaults so newly added
 * options work on existing installs.
 */
export async function getConfig(): Promise<DashboardConfig> {
  const raw = await redis.get(CONFIG_KEY);
  if (!raw) return DEFAULT_CONFIG;
  // `enabled` is the pre-teams (men only) shape; it seeds the men's switches.
  const saved = JSON.parse(raw) as Partial<DashboardConfig> & {
    enabled?: Record<ThreadKind, boolean>;
  };
  const { enabled: legacyEnabled, ...rest } = saved;
  /** One side's settings, filled from defaults (and legacy `enabled` for the men). */
  const team = (t: Team, legacy?: Record<ThreadKind, boolean>): TeamSettings => ({
    ...DEFAULT_CONFIG.teams[t],
    ...saved.teams?.[t],
    enabled: {
      ...DEFAULT_CONFIG.teams[t].enabled,
      ...legacy,
      ...saved.teams?.[t]?.enabled,
    },
  });
  return {
    ...DEFAULT_CONFIG,
    ...rest,
    teams: { men: team('men', legacyEnabled), women: team('women') },
    templates: {
      pre: { ...DEFAULT_CONFIG.templates.pre, ...saved.templates?.pre },
      match: { ...DEFAULT_CONFIG.templates.match, ...saved.templates?.match },
      post: { ...DEFAULT_CONFIG.templates.post, ...saved.templates?.post },
    },
  };
}

/** Persists the full config. */
export async function saveConfig(config: DashboardConfig): Promise<void> {
  await redis.set(CONFIG_KEY, JSON.stringify(config));
}
