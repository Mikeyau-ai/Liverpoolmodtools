// Builds a self-contained, shareable preview of the scoreboard post from
// dist/client plus an ESPN snapshot (see snapshot.json). No server needed:
// /api calls (crests included) are answered from the snapshot.
//   usage: node preview/build-preview.mjs <snapshot.json>
import fs from 'node:fs';

const snap = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
let js = fs.readFileSync('dist/client/default.js', 'utf8');
const css = fs.readFileSync('dist/client/default.css', 'utf8');

// Inline the banner photo (served from public/ in the real app) so the single file stays self-contained.
const stadium = `data:image/jpeg;base64,${fs.readFileSync('public/banner/stadium.jpg').toString('base64')}`;
js = js.replaceAll('banner/stadium.jpg', stadium);

// Keep the inline bundle from closing its own <script> tag.
js = js.replace(/<\/script/gi, '<\\/script');

const taken = new Date(snap.takenAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

// Answers the app's /api calls from the snapshot; votes and reminders are kept in memory only.
const shim = `
window.__SNAP__ = ${JSON.stringify(snap).replace(/</g, '\\u003c')};
(() => {
  const S = window.__SNAP__;
  const json = (d) => new Response(JSON.stringify(d), { headers: { 'Content-Type': 'application/json' } });
  const realFetch = window.fetch.bind(window);
  window.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (!u.startsWith('/api/')) return realFetch(url, opts);
    if (u === '/api/view') return json({ view: 'scoreboard' });
    if (u === '/api/scoreboard') return json(S.scoreboard);
    // /api/crest/<teamId> → embedded data URI
    if (u.startsWith('/api/crest/')) {
      const uri = S.crests[u.slice('/api/crest/'.length)];
      return uri ? json({ dataUri: uri }) : json({ type: 'error', message: 'No crest' });
    }
    // /api/match/<league>/<eventId>[/predict|/remind]
    const [, , section, league, eventId, action] = u.split('/');
    const match = section === 'match' ? S.matches[league + '/' + eventId] : undefined;
    if (!match) return json({ type: 'error', message: 'Not in this preview' });
    if (action === 'predict') {
      const { choice } = JSON.parse(opts.body || '{}');
      if (!match.prediction.myVote && !match.prediction.locked) { match.prediction[choice]++; match.prediction.myVote = choice; }
      return json(match.prediction);
    }
    if (action === 'remind') { match.reminded = !match.reminded; return json({ reminded: match.reminded }); }
    if (action === 'rate' && match.ratings) {
      // Fold this visitor's scores into the sample averages, like the real server does.
      const { ratings } = JSON.parse(opts.body || '{}');
      for (const p of match.ratings.players) {
        const n = Number(ratings?.[p.jersey]);
        if (!n) continue;
        p.avg = Math.round(((p.avg ?? 0) * p.votes + n) / (p.votes + 1) * 10) / 10;
        p.votes++;
      }
      match.ratings.mine = ratings;
      match.ratings.voters++;
      return json(match.ratings);
    }
    if (action === 'pick') {
      const { pick } = JSON.parse(opts.body || '{}');
      const [h, a] = String(pick).split('-').map(Number);
      const choice = h > a ? 'home' : h < a ? 'away' : 'draw';
      match.pick = { mine: pick, points: null };
      if (!match.prediction.myVote) { match.prediction[choice]++; match.prediction.myVote = choice; }
      return json({ pick: match.pick, prediction: match.prediction });
    }
    return json(match);
  };
})();`;

const page = `<title>r/LiverpoolFC Scoreboard</title>
<meta name="claude:viewport-fit-sides" content="cover">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@600;700&family=Source+Sans+3:wght@400;600&display=swap">
<style>${css}</style>
<style>
/* Layout: intro column beside a phone-width frame running the real app bundle; stacks on phones. */
:root {
  --bg: #f6f4f4; --fg: #1d1a1b; --muted: #6b6264; --line: #e3dcdd; --accent: #c8102e; --frame: #1d1a1b;
  --display: 'Barlow Condensed', 'Arial Narrow', sans-serif;
  --body: 'Source Sans 3', system-ui, sans-serif;
}
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) {
  --bg: #121011; --fg: #f1eced; --muted: #a59a9c; --line: #2c2627; --accent: #e8304b; --frame: #000; color-scheme: dark } }
:root[data-theme="dark"] {
  --bg: #121011; --fg: #f1eced; --muted: #a59a9c; --line: #2c2627; --accent: #e8304b; --frame: #000; color-scheme: dark }
html body { background: var(--bg); color: var(--fg); font-family: var(--body); }
.wrap { display: flex; flex-wrap: wrap; gap: 40px; align-items: flex-start; justify-content: center;
  max-width: 1040px; margin: 0 auto; padding-block: 40px;
  padding-left: max(16px, env(safe-area-inset-left, 0px)); padding-right: max(16px, env(safe-area-inset-right, 0px)); }
.intro { flex: 1 1 320px; max-width: 480px; min-width: 0; display: flex; flex-direction: column; gap: 16px; }
.eyebrow { font-family: var(--display); font-weight: 600; letter-spacing: .14em; text-transform: uppercase; color: var(--accent); font-size: .95rem; }
.intro h1 { font-family: var(--display); font-weight: 700; font-size: clamp(2.2rem, 5vw, 3.2rem); line-height: 1; text-wrap: balance; }
.intro p, .intro li { font-size: 1rem; line-height: 1.55; }
.intro ul { display: grid; gap: 6px; padding-left: 1.1em; list-style: disc; }
.intro h2 { font-family: var(--display); font-weight: 600; font-size: 1.25rem; letter-spacing: .04em; text-transform: uppercase; margin-top: 8px; }
.note { font-size: .85rem !important; color: var(--muted); border-top: 1px solid var(--line); padding-top: 12px; }
.phone { flex: 0 1 400px; width: 100%; max-width: 400px; height: min(740px, 85vh); min-height: 560px;
  border: 10px solid var(--frame); border-radius: 34px; overflow: hidden; box-shadow: 0 18px 50px rgb(0 0 0 / .25); }
.phone #root { height: 100%; }
kbd { font-family: var(--body); font-weight: 600; font-size: .9em; border: 1px solid var(--line); border-radius: 4px; padding: 0 4px; }
</style>
<div class="wrap">
  <section class="intro">
    <p class="eyebrow">Devvit app preview</p>
    <h1>r/LiverpoolFC live scoreboard</h1>
    <p>This is the real scoreboard post from the LFC mod dashboard app, running on a snapshot of ESPN data. Tap any match to open its match centre.</p>
    <h2>Try it</h2>
    <ul>
      <li>Upcoming fixtures and recent results across every competition</li>
      <li>Match centre tabs: Summary, Feed, Stats, Lineup, Last 5 (with head-to-head), Tables</li>
      <li>Open a recent result to try <kbd>Community Ratings</kbd>: rate the players and see the fans' Man of the Match</li>
      <li>Predict the exact score and set a kick-off reminder on an upcoming match</li>
    </ul>
    <h2>For mods (in the subreddit menu)</h2>
    <ul>
      <li>Automatic pre-match, match and post-match threads, timed from ESPN, each with an on/off switch and editable templates</li>
      <li>Word filter: banned words list with remove, filter to modqueue, or report</li>
      <li>Manual "post now" and a matchday check you can run any time</li>
    </ul>
    <p class="note">Fixtures, scores, lineups and stats were captured from ESPN on ${taken}; nothing updates in this preview. Poll counts, Community Ratings and the predictor league are sample numbers. Unofficial fan-made tool for r/LiverpoolFC, not affiliated with Liverpool FC or ESPN.</p>
  </section>
  <div class="phone"><div id="root"></div></div>
</div>
<script>${shim}</script>
<script type="module">${js}</script>
`;

fs.writeFileSync('preview/lfc-scoreboard-preview.html', page);
fs.writeFileSync(
  'preview/lfc-scoreboard-preview-standalone.html',
  `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n</head>\n<body>\n${page}</body>\n</html>\n`
);
console.log('wrote preview', Math.round(page.length / 1024), 'KB');
