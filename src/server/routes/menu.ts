import { Hono } from 'hono';
import { context, reddit } from '@devvit/web/server';
import type { UiResponse } from '@devvit/web/shared';
import type { FormField } from '@devvit/shared-types/shared/form.js';
import {
  COMPETITIONS,
  competitionKey,
  getConfig,
  type DashboardConfig,
} from '../core/config.ts';
import type { Team } from '../core/espn.ts';
import {
  ACTION_LABEL,
  getFilterConfig,
  getHitCount,
  type FilterAction,
} from '../core/filter.ts';
import {
  getLog,
  getTrackedStates,
  log,
  runMatchdayCheck,
  teamOf,
  type MatchState,
} from '../core/matchday.ts';
import {
  KIND_LABEL,
  PLACEHOLDER_HELP,
  THREAD_KINDS,
} from '../core/templates.ts';

/** Moderator menu actions (subreddit menu). */
export const menu = new Hono();

/** "Wed 28 Oct 20:00" in UK time. */
const uk = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));

/** Read-only dashboard rows for one fixture: each thread and whether it is queued, posted or off. */
function upcomingRows(s: MatchState, config: DashboardConfig): FormField[] {
  const f = s.fixture;
  const side = teamOf(f);
  const team = config.teams[side];
  const sideOff = !team.on || team.competitionsOff.includes(competitionKey(side, f.leagueSlug));
  return THREAD_KINDS.map((kind) => {
    const due = s.runAt[kind === 'post' ? 'poll' : kind];
    let status = 'Not queued';
    if (s.posts[kind]) status = 'Posted';
    // Jobs stay scheduled while a switch is off, but postThread skips them.
    else if (sideOff || !team.enabled[kind]) status = "Switched off, won't post";
    // Post-match has no fixed time: its job polls ESPN until the match ends.
    else if (due) status = kind === 'post' ? 'Queued: after full time' : `Queued: ${uk(due)} UK`;
    return {
      type: 'string',
      name: `upcoming_${f.eventId}_${kind}`,
      label: `${KIND_LABEL[kind]}: ${f.home} v ${f.away}`,
      defaultValue: status,
      disabled: true,
    };
  });
}

/** "2026-10-28T18:00Z Matchday check: ..." -> label "Wed 28 Oct, 18:00" and the message. */
function splitLogLine(line: string): { when: string; what: string } {
  const space = line.indexOf(' ');
  const when = new Date(line.slice(0, space).replace('Z', ':00Z'));
  return Number.isNaN(when.getTime())
    ? { when: 'Earlier', what: line }
    : { when: uk(when.toISOString()), what: line.slice(space + 1) };
}

/** A switch with a one-line, plain-English explanation underneath. */
const toggle = (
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

/** Form field name for one competition switch (field names avoid the dots in ESPN slugs). */
export const compField = (team: Team, key: string) =>
  `${team}Comp_${key.replace(/\W/g, '_')}`;

/**
 * One side's two dashboard sections: "threads" (master switch + the three
 * thread types) and "competitions", kept apart so neither is a wall of switches.
 */
function teamGroups(
  config: DashboardConfig,
  team: Team,
  n: number,
  helpText: string
): FormField[] {
  const t = config.teams[team];
  const who = team === 'men' ? "men's" : "women's";
  const comps = [
    ...Object.entries(COMPETITIONS[team]),
    ['other', 'Other competitions (friendlies etc.)'] as const,
  ];
  const title = team === 'men' ? "Men's team" : "Women's team";
  const threads: FormField = {
    type: 'group',
    label: `${n}. ${title}: which threads`,
    helpText,
    fields: [
      toggle(
        `${team}On`,
        `Post threads for ${who} matches`,
        `Master switch. Off = nothing is posted for the ${who} team, whatever the switches below say.`,
        t.on
      ),
      toggle(
        `${team}PreEnabled`,
        'Post the PRE-MATCH thread',
        'Goes up the day before (see section 5 for timings).',
        t.enabled.pre
      ),
      toggle(
        `${team}MatchEnabled`,
        'Post the MATCH thread',
        'Goes up shortly before kick-off, with lineups once announced.',
        t.enabled.match
      ),
      toggle(
        `${team}PostEnabled`,
        'Post the POST-MATCH thread',
        'Goes up a few minutes after the final whistle (waits for extra time and penalties).',
        t.enabled.post
      ),
    ],
  };
  const competitions: FormField = {
    type: 'group',
    label: `${n + 1}. ${title}: which competitions`,
    helpText: `Switch a competition off and its ${who} matches get no threads at all.`,
    fields: comps.map(([key, name]) =>
      toggle(
        compField(team, key),
        name,
        key === 'other' ? 'Any competition not listed above.' : `${who[0]!.toUpperCase()}${who.slice(1)} ${name} matches.`,
        !t.competitionsOff.includes(key)
      )
    ),
  };
  return [threads, competitions];
}

/**
 * Builds the dashboard form: what's happening now, then the settings in
 * numbered sections, each switch explained in plain English for mods who've
 * never seen the app before. Templates come last as "advanced".
 */
async function buildDashboard(): Promise<{
  description: string;
  fields: FormField[];
}> {
  const [config, states, logLines] = await Promise.all([
    getConfig(),
    getTrackedStates(),
    getLog(),
  ]);
  const upcoming = states.filter(
    (s) => new Date(s.fixture.kickoff).getTime() > Date.now() - 5 * 3_600_000
  );
  const next = upcoming[0]?.fixture;
  const status = next
    ? `Next match: ${next.home} v ${next.away}, ${next.competition}, ${uk(next.kickoff)} UK.`
    : 'No match close enough to queue yet. The app checks ESPN every 6 hours by itself.';
  const queue = upcoming.flatMap((s) => upcomingRows(s, config));
  // Single-line read-only fields: unlike text boxes they don't trap the scroll wheel.
  const activity: FormField[] = logLines.slice(0, 5).map((line, i) => {
    const { when, what } = splitLogLine(line);
    return {
      type: 'string',
      name: `activity${i}`,
      label: when,
      defaultValue: what,
      disabled: true,
    };
  });

  const fields: FormField[] = [
    {
      type: 'group',
      label: 'Upcoming posts',
      helpText: 'Threads are queued about 2 days before kick-off, or nearer if you post by hours.',
      fields: queue.length
        ? queue
        : [
            {
              type: 'string',
              name: 'upcoming0',
              label: 'Nothing queued',
              defaultValue: 'No match close enough yet.',
              disabled: true,
            },
          ],
    },
    {
      type: 'group',
      label: 'Recent activity (newest first)',
      helpText:
        'What the app did and when. New to this? Open LFC Mod Tools → Help: how this app works.',
      fields: activity.length
        ? activity
        : [
            {
              type: 'string',
              name: 'activity0',
              label: 'Nothing yet',
              defaultValue: 'No activity yet.',
              disabled: true,
            },
          ],
    },
    ...teamGroups(
      config,
      'men',
      1,
      "The app finds every men's match on ESPN and posts these by itself. Turn one off if something goes wrong; you can still post it by hand from LFC Mod Tools."
    ),
    ...teamGroups(
      config,
      'women',
      3,
      "Same for Liverpool Women (WSL and cups). Titles say \"Liverpool Women\" so they can't be mixed up with men's threads."
    ),
    {
      type: 'group',
      label: '5. When to post',
      helpText: "Usually fine as they are. Applies to both men's and women's matches.",
      fields: [
        {
          type: 'select',
          name: 'preMatchTiming',
          label: 'Pre-match thread: when',
          options: [
            { label: 'A number of hours before kick-off', value: 'hours' },
            { label: 'At a set time (UK) the day before', value: 'dayBefore' },
          ],
          defaultValue: [config.preMatchTiming],
          required: true,
        },
        {
          type: 'number',
          name: 'preMatchHoursBefore',
          label: 'Pre-match thread: hours before kick-off',
          helpText: 'Used with "hours before kick-off". Between 1 and 36. Default 24.',
          defaultValue: config.preMatchHoursBefore,
        },
        {
          type: 'number',
          name: 'preMatchDayBeforeHour',
          label: 'Pre-match thread: hour of the day before (UK time, 0-23)',
          helpText:
            'Used with "a set time the day before". 7 = 7am UK time (GMT in winter, BST in summer). Default 7.',
          defaultValue: config.preMatchDayBeforeHour,
        },
        {
          type: 'number',
          name: 'matchMinutesBefore',
          label: 'Match thread: minutes before kick-off',
          helpText:
            'Between 0 and 240. Default 60, which is when lineups usually appear.',
          defaultValue: config.matchMinutesBefore,
        },
        {
          type: 'number',
          name: 'postMatchPollStartMinutes',
          label: 'Post-match: start checking for full time after (minutes)',
          helpText:
            'Between 90 and 180. Default 105. It posts as soon as the match has finished.',
          defaultValue: config.postMatchPollStartMinutes,
        },
      ],
    },
    {
      type: 'group',
      label: '6. How the threads look',
      helpText:
        'An "interactive card" is the live match centre (crests, score, tabs). A "text post" is a normal post written from the templates (LFC Mod Tools → Post templates).',
      fields: [
        toggle(
          'interactivePreMatchThread',
          'Pre-match thread: interactive card',
          'Countdown, Who wins? poll, Remind me, recent form. Off = text post.',
          config.interactivePreMatchThread
        ),
        toggle(
          'interactiveMatchThread',
          'Match thread: interactive card',
          'Live score, match feed, stats, lineups. Off = text post (works everywhere, incl. old Reddit).',
          config.interactiveMatchThread
        ),
        toggle(
          'interactivePostMatchThread',
          'Post-match thread: interactive card',
          'Final score, stats and Community Ratings. Off = text post.',
          config.interactivePostMatchThread
        ),
      ],
    },
    {
      type: 'group',
      label: '7. Pinning and comment sort',
      fields: [
        toggle(
          'stickyMatchThread',
          'Pin (sticky) the match thread',
          'Keeps it at the top of the sub during the game.',
          config.stickyMatchThread
        ),
        toggle(
          'matchThreadSortNew',
          'Sort comments by New on all posts',
          'Pre-match, match, post-match and scoreboard posts: newest comments show first.',
          config.matchThreadSortNew
        ),
        toggle(
          'stickyPostMatchThread',
          'Pin (sticky) the post-match thread',
          'Keeps it at the top after the game.',
          config.stickyPostMatchThread
        ),
        toggle(
          'unstickyPrevious',
          'Unpin the match thread when post-match goes up',
          'Stops the sub top filling up with old threads.',
          config.unstickyPrevious
        ),
      ],
    },
    {
      type: 'group',
      label: '8. During the match',
      fields: [
        toggle(
          'liveThreadUpdates',
          'Live score in the text match thread',
          'Every couple of minutes the app writes the score, goals and red cards at the top. Only for text match threads (cards are live already).',
          config.liveThreadUpdates
        ),
        toggle(
          'goalComments',
          'Comment each goal and red card',
          'The app comments "GOAL! 34\' Salah" in the match thread as it happens.',
          config.goalComments
        ),
        toggle(
          'lockMatchThreadAtFullTime',
          'Lock the match thread at full time',
          'Moves the conversation to the post-match thread. Mods can still unlock it.',
          config.lockMatchThreadAtFullTime
        ),
      ],
    },
    {
      type: 'group',
      label: '9. Fan features (in the match centre)',
      fields: [
        toggle(
          'communityRatings',
          'Community Ratings',
          "After full time, fans rate Liverpool's players 1–10 (once each). Shows the community average and the fans' Man of the Match.",
          config.communityRatings
        ),
        toggle(
          'scorePredictor',
          'Score predictor league',
          'Fans predict the exact score before kick-off. Exact score = 3 pts, right result = 1. A season-long table ranks the best predictors.',
          config.scorePredictor
        ),
        toggle(
          'leagueTable',
          'League table tab',
          "Shows the competition's table (the Premier League table for cup games), with both teams highlighted.",
          config.leagueTable
        ),
      ],
    },
  ];

  const description = `${status}\n\nChange what you need, then tap Save. Nothing changes until you save.`;
  return { description, fields };
}

/**
 * Post templates, on their own screen so the dashboard stays short: one
 * group per thread type with its title and text.
 */
async function openTemplates(): Promise<UiResponse> {
  const config = await getConfig();
  const fields: FormField[] = THREAD_KINDS.map((kind) => ({
    type: 'group',
    label: `${KIND_LABEL[kind]} thread`,
    fields: [
      {
        type: 'string',
        name: `${kind}Title`,
        label: 'Title',
        defaultValue: config.templates[kind].title,
      },
      {
        type: 'paragraph',
        name: `${kind}Body`,
        label: 'Text (text posts only)',
        defaultValue: config.templates[kind].body,
      },
    ],
  }));
  fields.push(
    toggle(
      'resetTemplates',
      'Reset all templates to the originals when I save',
      'Use this if a template gets messed up.',
      false
    )
  );
  return {
    showForm: {
      name: 'templates',
      form: {
        title: 'Post templates',
        description: `The words used for thread titles and text posts. Words in {curly brackets} are filled in automatically: ${PLACEHOLDER_HELP}`,
        fields,
        acceptLabel: 'Save',
        cancelLabel: 'Close',
      },
    },
  };
}

/** Opens the mod dashboard form. */
async function openDashboard(): Promise<UiResponse> {
  const { description, fields } = await buildDashboard();
  return {
    showForm: {
      name: 'dashboard',
      form: {
        title: 'LFC Mod Dashboard',
        description,
        fields,
        acceptLabel: 'Save',
        cancelLabel: 'Close',
      },
    },
  };
}

/** Runs the matchday check on demand and reports the result. */
async function runCheck(): Promise<UiResponse> {
  try {
    const result = await runMatchdayCheck();
    return { showToast: result.message };
  } catch (err) {
    return { showToast: `Check failed: ${String(err)}` };
  }
}

/** Opens the manual "post now" form for tracked fixtures. */
async function openPostNow(): Promise<UiResponse> {
  let states = await getTrackedStates();
  if (states.length === 0) {
    // Nothing tracked yet — try ESPN once before giving up.
    await runMatchdayCheck().catch(() => undefined);
    states = await getTrackedStates();
  }
  if (states.length === 0) {
    return { showToast: 'No Liverpool fixture in the posting window.' };
  }
  const fixtureOptions = states.map((s) => ({
    label: `${s.fixture.home} v ${s.fixture.away} (${uk(s.fixture.kickoff)})`,
    value: s.fixture.eventId,
  }));
  return {
    showForm: {
      name: 'postNow',
      form: {
        title: 'Post a thread now',
        description:
          'Posts immediately, even if auto-post for that type is off.',
        fields: [
          {
            type: 'select',
            name: 'eventId',
            label: 'Fixture',
            options: fixtureOptions,
            defaultValue: [fixtureOptions[0]!.value],
            required: true,
          },
          {
            type: 'select',
            name: 'kind',
            label: 'Thread',
            options: THREAD_KINDS.map((k) => ({
              label: KIND_LABEL[k],
              value: k,
            })),
            defaultValue: ['match'],
            required: true,
          },
          {
            type: 'boolean',
            name: 'force',
            label:
              'Post again even if already posted (e.g. you deleted a broken one)',
            defaultValue: false,
          },
        ],
        acceptLabel: 'Post',
      },
    },
  };
}

/** Creates the interactive scoreboard post and takes the mod to it. */
async function createScoreboard(): Promise<UiResponse> {
  try {
    const post = await reddit.submitCustomPost({
      subredditName: context.subredditName,
      title: 'Liverpool FC Scoreboard: results, fixtures & live match centre',
      entry: 'default',
      postData: { view: 'scoreboard' },
      textFallback: {
        text: 'Live Liverpool scoreboard. Open this post on new Reddit or the official app to see it.',
      },
    });
    // A failed sort shouldn't report the already-created post as failed.
    try {
      const { matchThreadSortNew } = await getConfig();
      if (matchThreadSortNew) await post.setSuggestedCommentSort('NEW');
    } catch (err) {
      await log(`Scoreboard: posted but comment sort failed: ${String(err)}`);
    }
    await log(`Scoreboard post created ${post.permalink}`);
    return {
      showToast: 'Scoreboard posted',
      navigateTo: `https://www.reddit.com${post.permalink}`,
    };
  } catch (err) {
    return { showToast: `Failed: ${String(err)}` };
  }
}

/** Opens the banned-words filter form. */
async function openWordFilter(): Promise<UiResponse> {
  const [config, hits] = await Promise.all([getFilterConfig(), getHitCount()]);
  return {
    showForm: {
      name: 'wordFilter',
      form: {
        title: 'LFC Word Filter',
        description: `The app's own filter, separate from AutoModerator. ${hits} item(s) actioned so far.`,
        fields: [
          {
            type: 'boolean',
            name: 'enabled',
            label: 'Filter ON',
            defaultValue: config.enabled,
          },
          {
            type: 'select',
            name: 'action',
            label: 'When a banned word is found',
            options: (Object.keys(ACTION_LABEL) as FilterAction[]).map((a) => ({
              label: ACTION_LABEL[a],
              value: a,
            })),
            defaultValue: [config.action],
            required: true,
          },
          {
            type: 'paragraph',
            name: 'words',
            label: 'Banned words (one per line)',
            helpText:
              'word = whole word only · word* = starts with · *word* = anywhere, even inside words · phrases allowed. Not case-sensitive.',
            defaultValue: config.words.join('\n'),
          },
          {
            type: 'boolean',
            name: 'checkPosts',
            label: 'Check posts (title + body)',
            defaultValue: config.checkPosts,
          },
          {
            type: 'boolean',
            name: 'checkComments',
            label: 'Check comments',
            defaultValue: config.checkComments,
          },
          {
            type: 'boolean',
            name: 'exemptMods',
            label: 'Ignore moderators',
            defaultValue: config.exemptMods,
          },
        ],
        acceptLabel: 'Save',
      },
    },
  };
}

/** One help topic: a heading with read-only text underneath. */
const helpTopic = (name: string, label: string, text: string): FormField => ({
  type: 'paragraph',
  name,
  label,
  defaultValue: text,
  disabled: true,
});

/** Opens the read-only "how this app works" guide for mods new to the app. */
async function openHelp(): Promise<UiResponse> {
  return {
    showForm: {
      name: 'help',
      form: {
        title: 'Help: how this app works',
        description:
          'A quick guide for mods. Nothing here changes any settings.',
        fields: [
          helpTopic(
            'helpOverview',
            'The short version',
            "The app watches ESPN for every Liverpool match (all competitions) and does the match-day work by itself: pre-match, match and post-match threads, live score updates, and fan features like Community Ratings. You normally don't need to do anything. Settings live in LFC Mod Tools → Dashboard."
          ),
          helpTopic(
            'helpTimeline',
            'What happens on a match day',
            [
              '• Every 6 hours the app checks ESPN for the next match.',
              '• ~24h before kick-off: pre-match thread (countdown, Who wins? poll, Remind me).',
              '• ~60 min before: match thread (lineups once announced), pinned.',
              '• During the game: live score / goal comments, if switched on.',
              '• A few minutes after full time: post-match thread, and Community Ratings open.',
              'Kick-off moved? The app notices on its next check and moves the threads too.',
            ].join('\n')
          ),
          helpTopic(
            'helpProblems',
            'Something went wrong?',
            [
              '• Thread missing or broken: LFC Mod Tools → Post a thread now. Tick "Post again" to replace one you deleted.',
              "• Stop a thread type or competition posting: Dashboard → sections 1–2 (men) or 3–4 (women), switch it off, Save.",
              '• Fixture not showing: LFC Mod Tools → Run matchday check now.',
              '• See what the app did and when: Dashboard → "Recent activity".',
              'Deleting a thread never makes the app post it again by itself.',
            ].join('\n')
          ),
          helpTopic(
            'helpFans',
            'Fan features',
            [
              "• Community Ratings: after full time fans rate Liverpool's players 1–10, once each. The match centre shows the community average and the fans' Man of the Match.",
              '• Score predictor: fans predict the exact score before kick-off (exact = 3 pts, right result = 1) and climb a season-long table.',
              "• League table: the competition's table, both teams highlighted.",
              'Each can be switched off in Dashboard → section 9.',
            ].join('\n')
          ),
          helpTopic(
            'helpOther',
            'Other tools',
            [
              '• Word filter: a banned-words list (separate from AutoModerator). Choose remove, send to the mod queue, or report.',
              '• Create scoreboard post: an always-on post with fixtures, results and the match centre. Pin it if you like.',
              'Scores and fixtures come from ESPN, so they can lag a minute behind TV.',
            ].join('\n')
          ),
        ],
        acceptLabel: 'Got it',
        cancelLabel: 'Close',
      },
    },
  };
}

/** Everything reachable from the single "LFC Mod Tools" menu item, in picker order. */
export const MOD_TOOLS: Record<
  string,
  { label: string; run: () => Promise<UiResponse> }
> = {
  dashboard: {
    label: "Dashboard: settings and what's happening",
    run: openDashboard,
  },
  postNow: {
    label: 'Post a thread now (or replace a broken one)',
    run: openPostNow,
  },
  runCheck: { label: 'Run matchday check now', run: runCheck },
  wordFilter: { label: 'Word filter (banned words)', run: openWordFilter },
  templates: { label: 'Post templates (thread wording)', run: openTemplates },
  scoreboard: { label: 'Create scoreboard post', run: createScoreboard },
  help: { label: 'Help: how this app works', run: openHelp },
};

/**
 * The one menu entry (subreddit and post menus). Devvit menus can't nest and
 * forms have no tap-to-pick list, so this opens a dropdown picker with the
 * Dashboard already chosen; its submit handler opens the chosen tool.
 */
menu.post('/tools', async (c) => {
  return c.json<UiResponse>(
    {
      showForm: {
        name: 'modTools',
        form: {
          title: 'LFC Mod Tools',
          description:
            'Dashboard is already chosen: just tap Open. For anything else, pick it from the list first. New here? Choose "Help: how this app works".',
          fields: [
            {
              type: 'select',
              name: 'tool',
              label: 'Tool',
              options: Object.entries(MOD_TOOLS).map(([value, t]) => ({
                label: t.label,
                value,
              })),
              defaultValue: ['dashboard'],
              required: true,
            },
          ],
          acceptLabel: 'Open',
        },
      },
    },
    200
  );
});
