# LFC Mod Dashboard (Devvit)

Mod tools for r/LiverpoolFC. Automatically posts pre-match, match and post-match threads for every Liverpool fixture (all competitions), timed from ESPN fixture data, with live match-thread updates and fan features (Community Ratings, score predictor, league table). Every feature has an on/off switch in the dashboard, and **LFC Mod Tools → Help: how this app works** explains it all for new mods.

## How it works

- **Matchday check** (cron, every 6h, plus on install/upgrade and from the mod menu): reads Liverpool's upcoming fixtures from ESPN and, for any match inside the posting window, schedules:
  - **Pre-match thread**: at a set UK time the day before (default 7am), or X hours before kickoff
  - **Match thread**: X minutes before kickoff (default 60, so lineups are usually out). Optionally stickied. Comments on every post the app makes sort by New (one Dashboard toggle).
  - **Post-match thread**: polls ESPN every minute from 105 min after kickoff and posts as soon as the match is marked complete (FT / AET / pens). Optionally unstickies the match thread and stickies the post-match thread, which is unstickied again 6 hours after it goes up.
- **Men's and women's teams**: each side has a master on/off switch, its own pre-match / match / post-match switches, and a switch per competition (Premier League, Champions League, FA Cup, League Cup, WSL, etc., plus "other" for friendlies). The women's side is off by default; its threads say "Liverpool Women".
- If ESPN moves the kickoff, jobs are cancelled and rescheduled on the next check. Each job also checks ESPN again just before it acts, so nothing goes out for a match that has since been postponed, cancelled or moved. A changed kickoff is only acted on once ESPN has given it for 5 minutes, as it can be wrong for a moment; if ESPN stays wrong for much longer than that, threads can go out late or be missed (use Post now). A match moved to another UK date (12+ hours) gets a fresh set of threads; if it moves back, the first set still counts.
- If ESPN or Reddit fails when a thread is due, it is tried again after 2, 5, 10 and 20 minutes, then every 30 minutes three more times. Before retrying, the app looks for a post Reddit created despite the error, so a retry doesn't post twice.
- Posts are claimed atomically in Redis, so a thread is never posted twice.

## Live scoreboard (interactive post)

Created from **LFC Mod Tools → Create scoreboard post**. Shows upcoming fixtures and the last 5 results (all competitions) with team crests. Live matches refresh every 10s (from 5 min before kick-off), otherwise every 5 min. Tapping a match opens the **match centre**:

- Score header with crests, venue and links to the app's pre-match, match and post-match threads; a countdown before kick-off
- **Who wins?** poll (one vote per user, closes 5 min before kickoff), or the **score predictor** when it's switched on
- **Remind me**: DM about 5 min before kickoff
- Before kick-off the panel has its own look: a big countdown instead of a score, and a **Preview** tab (form, league position, goals, clean sheets, head-to-head) in place of Summary, Feed and Stats
- Tabs: **Ratings** (after full time), **Summary**, **Feed**, **Stats**, **Lineup** (opens first once lineups are announced; "Show full lineups ⤢" opens full screen on desktop), **Last 5** (Liverpool first, plus head-to-head), **Tables** (league table + predictor league)
- On phones the inline post doesn't scroll; an **Open full match centre ⤢** bar opens Reddit's full-screen view

Each thread type can be an **interactive card** (this match centre) or a **text post** from the templates (dashboard section 6). Text templates are always used as the fallback for old Reddit and 3rd-party apps.

## Match-day features (dashboard section 8)

| Switch | Default | What it does |
|---|---|---|
| Live score in the text match thread | On | Every 30s from kick-off, writes a "🔴 LIVE 1-0 (67')" block with goals and red cards at the top of a **text** match thread. Stops at full time with the final score. |
| Comment each goal and red card | Off | The app comments "⚽ GOAL! 34' Salah for Liverpool" in the match thread, once per event. |
| Lock the match thread at full time | Off | Locks it when ESPN marks the match finished, so talk moves to the post-match thread. |

## Fan features (dashboard section 9)

| Switch | Default | What it does |
|---|---|---|
| Community Ratings | On | After full time, fans rate Liverpool's players (starting XI + subs who came on) 1–10, once each, for a week. Shows community averages and the fans' Man of the Match (highest average among players rated by at least a third of raters). |
| Score predictor league | Off | Fans predict the exact score until 5 min before kick-off. Exact = 3 pts, right result = 1. Scored automatically at full time into a season table (seasons start in July). |
| League table tab | On | The competition's table from ESPN (Premier League or WSL table for cup ties), both teams highlighted. |

## Animations (dashboard section 10)

Played over the match centre for anyone who has it open when it happens (never replayed for latecomers). People with "reduce motion" on get a plain message instead.

| Switch | Default | What it does |
|---|---|---|
| Goals | On | A ball hits the net with the scorer and score; bigger, with flares, for Liverpool. |
| Match start and end | On | The countdown spins into the score at kick-off, rolling one match and sideways the next. Full time shows the winner's crest, with confetti for a Liverpool win. |

## Mod menu: **LFC Mod Tools** (mods only)

One entry in both the subreddit ··· menu and every post's ··· menu (the Reddit mobile app shows app actions in post menus). It opens a picker (Dashboard already chosen, so usually just tap Open) for:

| Tool | What it does |
|---|---|
| **Dashboard** | The next match, an **Upcoming posts** list (each thread: queued and when, posted, or switched off), the last 5 things the app did, then numbered sections, each switch with a one-line explanation: 1–2 men's threads and competitions, 3–4 women's threads and competitions, 5 when to post, 6 how the threads look, 7 pinning and comment sort, 8 during the match, 9 fan features |
| **Post templates** | Title and text for each thread type, with a reset-to-originals switch |
| **Post a thread now** | Manually posts any thread for a tracked fixture (works even if that auto-post is OFF; can force a re-post) |
| **Run matchday check now** | Re-reads ESPN and (re)schedules immediately |
| **Word filter** | Banned-words list with an ON/OFF switch and one action: remove, filter to modqueue, or report. Checks new posts (title + body) and/or comments; can ignore mods. Separate from AutoModerator. |
| **Create scoreboard post** | Posts the live scoreboard (sticky it yourself if wanted) |
| **Help: how this app works** | Plain-English guide for new mods: match-day timeline, fixing problems, fan features |

Turning a thread type OFF takes effect immediately. Already-scheduled jobs check the toggle when they fire.

### Template placeholders

`{home} {away} {opponent} {competition} {venue} {date_uk} {kickoff_uk} {home_score} {away_score} {score} {status} {goals} {red_cards} {lineups} {espn_link} {pre_thread} {match_thread}`

Times are UK time (GMT/BST handled automatically). An unknown placeholder is left visible in the post so typos are obvious. Links with an empty URL (e.g. no pre-match thread was posted) are dropped.

### Word filter list syntax

One entry per line: `word` matches the whole word only, `word*` matches words starting with it, `*word*` matches anywhere (even inside other words), and phrases are allowed. Matching ignores case. Actions taken show in the dashboard's activity log.

## Shareable preview

`preview/lfc-scoreboard-preview-standalone.html` is a single file anyone can open in a browser: the real scoreboard bundle running on a snapshot of ESPN data. To rebuild it with fresh data or after UI changes:

```bash
npm run build
node --experimental-strip-types preview/snapshot.ts preview/snapshot.json
node preview/build-preview.mjs preview/snapshot.json
```

## Fetch Domains

The following domains are requested for this app:

- `a.espncdn.com`: team crest images (small resized PNGs) shown on the scoreboard. Crests for every Premier League, EFL, National League, Champions League, Europa League and Conference League club ship with the app in `public/crests/`. This domain is only a fallback for any other team (e.g. a friendly opponent): the web view can't load external images, so the server fetches that crest once, caches it in Redis, and serves it from `/api/crest/:teamId`.
- `site.api.espn.com`: fetches Liverpool FC's fixture list (kickoff times, competition, venue) and per-match summaries (score, goals, red cards, lineups) used to time and fill in match threads. Read-only GET requests; no user data is sent.

## Team crests

Bundled in `public/crests/{espnTeamId}.png` (~210 clubs, ~1.4 MB). Refresh each season, and after the European league-phase draw:

```bash
node tools/fetch-crests.mjs
```

Then make the sharp versions used by the full-time animation (`public/crests-large/`, ~6 MB; needs Python with Pillow):

```bash
python tools/large-crests.py
```

Both only download crests that aren't there yet. A team with no bundled crest falls back to the `/api/crest` proxy, then to a coloured abbreviation badge.

## Match centre banner

The header behind the crests is a blurred photo of the Kop at night (`public/banner/stadium.jpg`, supplied by the mods; replace the file to change it) with a paint splash in each team's kit colour, built automatically for every fixture. Two switches at the top of `src/client/Banner.tsx` change the look: `BACKDROP_STYLE` (`'photo'` or `'drawn'` crowd and pitch) and `SPLASH_STYLE` (`'patch'` around each crest, or `'streaks'` from the edges).

## Development

```bash
npm install
npm run login        # devvit login
npm run dev          # playtest on your test subreddit
npm run test:unit    # parsing / template / timing tests
npm run deploy       # typecheck + lint + upload
```
