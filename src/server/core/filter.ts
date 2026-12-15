/**
 * Banned-words filter: the app's own lightweight AutoMod. Checks new posts and
 * comments against the dashboard word list and removes / filters / reports.
 * Does not read or change the subreddit's AutoModerator config.
 */
import { cache, context, reddit, redis } from '@devvit/web/server';
import { log } from './matchday.ts';
import { compileMatcher } from './wordfilter.ts';

/** What happens to a post/comment that matches. */
export type FilterAction = 'remove' | 'filter' | 'report';

export const ACTION_LABEL: Record<FilterAction, string> = {
  remove: 'Remove',
  filter: 'Filter to modqueue (hidden until approved)',
  report: 'Report (stays up, mods alerted)',
};

/** Filter settings edited from the "LFC: Word filter" form. */
export type FilterConfig = {
  /** Master on/off switch. */
  enabled: boolean;
  words: string[];
  action: FilterAction;
  checkPosts: boolean;
  checkComments: boolean;
  /** Skip content from subreddit moderators. */
  exemptMods: boolean;
};

export const DEFAULT_FILTER: FilterConfig = {
  enabled: false,
  words: [],
  action: 'filter',
  checkPosts: true,
  checkComments: true,
  exemptMods: true,
};

const FILTER_KEY = 'lfc:filter';
const HITS_KEY = 'lfc:filter:hits';

/** Loads filter config, filling new fields from defaults. */
export async function getFilterConfig(): Promise<FilterConfig> {
  const raw = await redis.get(FILTER_KEY);
  return raw ? { ...DEFAULT_FILTER, ...(JSON.parse(raw) as Partial<FilterConfig>) } : DEFAULT_FILTER;
}

/** Saves filter config. */
export async function saveFilterConfig(config: FilterConfig): Promise<void> {
  await redis.set(FILTER_KEY, JSON.stringify(config));
}

/** Total items actioned since install, shown in the form. */
export async function getHitCount(): Promise<number> {
  return Number((await redis.get(HITS_KEY)) ?? 0);
}

/** Moderator usernames (lower-case), cached for 10 minutes. */
async function getModNames(): Promise<string[]> {
  return cache(
    async () => {
      const mods = await reddit.getModerators({ subredditName: context.subredditName }).all();
      return mods.map((m) => m.username.toLowerCase());
    },
    { key: 'lfc:filter:mods', ttl: 600 }
  );
}

/** One item from a trigger, normalised for checking. */
export type FilterTarget = {
  kind: 'post' | 'comment';
  id: string;
  text: string;
  author: string;
};

/**
 * Checks one post/comment and applies the configured action on a match.
 * Never throws — a filter failure must not break the trigger.
 */
export async function checkContent(target: FilterTarget): Promise<void> {
  try {
    const config = await getFilterConfig();
    if (!config.enabled || config.words.length === 0) return;
    if (target.kind === 'post' ? !config.checkPosts : !config.checkComments) return;
    if (!target.text.trim()) return;

    const author = target.author.toLowerCase();
    // Never act on the app's own posts (match threads mention all sorts).
    const appUser = (await reddit.getAppUser())?.username?.toLowerCase();
    if (author === appUser || author === 'automoderator') return;
    if (config.exemptMods && (await getModNames()).includes(author)) return;

    const hit = compileMatcher(config.words)(target.text);
    if (!hit) return;

    const thing =
      target.kind === 'post'
        ? await reddit.getPostById(target.id as `t3_${string}`)
        : await reddit.getCommentById(target.id as `t1_${string}`);
    const reason = `Word filter: "${hit}"`;
    if (config.action === 'remove') await thing.remove(false);
    else if (config.action === 'filter') await thing.filter({ reason });
    else await reddit.report(thing, { reason });

    await redis.incrBy(HITS_KEY, 1);
    await log(`Word filter ${config.action}: ${target.kind} by u/${target.author} matched "${hit}"`);
  } catch (err) {
    console.error('word filter failed', target.id, err);
  }
}
