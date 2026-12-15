// Downloads team crests from ESPN into public/crests/{teamId}.png so they ship
// with the app (Devvit fetch to a.espncdn.com needs Reddit approval; bundled
// files don't). Re-run each season / after European draws:
//   node tools/fetch-crests.mjs
import fs from 'node:fs';
import path from 'node:path';

/** Every competition Liverpool can meet a team in, plus their league rivals' cup opponents. */
const LEAGUES = [
  'eng.1', // Premier League
  'eng.2', // Championship  (FA Cup / Carabao Cup opponents)
  'eng.3', // League One
  'eng.4', // League Two
  'eng.5', // National League (FA Cup)
  'uefa.champions',
  'uefa.europa',
  'uefa.europa.conf',
  // Liverpool Women
  'eng.w.1', // Women's Super League
  'eng.w.fa', // Women's FA Cup
  'eng.w.league_cup', // WSL Players Cup
  'uefa.wchampions',
];
const OUT = path.resolve('public/crests');
const crestUrl = (id) =>
  `https://a.espncdn.com/combiner/i?img=/i/teamlogos/soccer/500/${id}.png&w=80&h=80`;

/** Team ids that have a logo on ESPN for one league. */
async function teamIds(league) {
  const res = await fetch(`https://site.api.espn.com/apis/site/v2/sports/soccer/${league}/teams`);
  const data = await res.json();
  return (data.sports?.[0]?.leagues?.[0]?.teams ?? [])
    .filter((t) => t.team?.logos?.length)
    .map((t) => String(t.team.id));
}

/** ESPN ids of the Liverpool sides (men, women) and the competitions each plays in. */
const SIDES = {
  364: ['eng.1', 'eng.fa', 'eng.league_cup', 'uefa.champions', 'uefa.europa'],
  19971: ['eng.w.1', 'eng.w.fa', 'eng.w.league_cup', 'uefa.wchampions'],
};

/** Every team on either Liverpool side's ESPN schedule (fixtures and results, any competition, friendlies too). */
async function scheduleOpponentIds() {
  const ids = [];
  // `all` + fixture=true = upcoming everywhere; past results only come per competition.
  const feeds = Object.entries(SIDES).flatMap(([team, leagues]) =>
    [`all/teams/${team}/schedule?fixture=true`, `all/teams/${team}/schedule`].concat(
      leagues.map((l) => `${l}/teams/${team}/schedule`)
    )
  );
  for (const feed of feeds) {
    const res = await fetch(`https://site.api.espn.com/apis/site/v2/sports/soccer/${feed}`);
    // A competition a side isn't in this season can 404 — skip it.
    if (!res.ok) continue;
    const data = await res.json();
    for (const e of data.events ?? [])
      for (const c of e.competitions?.[0]?.competitors ?? []) if (c.team?.id) ids.push(String(c.team.id));
  }
  return ids;
}

fs.mkdirSync(OUT, { recursive: true });
const ids = new Set(Object.keys(SIDES));
for (const league of LEAGUES) {
  const found = await teamIds(league);
  found.forEach((id) => ids.add(id));
  console.log(`${league}: ${found.length} teams`);
}
const opponents = await scheduleOpponentIds();
opponents.forEach((id) => ids.add(id));
console.log(`Liverpool schedule: ${new Set(opponents).size} teams`);

// Download in small parallel batches; skip crests we already have.
const todo = [...ids].filter((id) => !fs.existsSync(path.join(OUT, `${id}.png`)));
let failed = 0;
for (let i = 0; i < todo.length; i += 8) {
  await Promise.all(
    todo.slice(i, i + 8).map(async (id) => {
      const res = await fetch(crestUrl(id));
      if (!res.ok) return void failed++;
      fs.writeFileSync(path.join(OUT, `${id}.png`), Buffer.from(await res.arrayBuffer()));
    })
  );
}
const files = fs.readdirSync(OUT);
const kb = files.reduce((n, f) => n + fs.statSync(path.join(OUT, f)).size, 0) / 1024;
console.log(`${ids.size} teams, ${todo.length - failed} downloaded, ${failed} failed; ${files.length} crests, ${Math.round(kb)} KB`);
