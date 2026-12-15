// Captures a live ESPN snapshot through the app's own parsers, for the shareable preview.
import fs from 'node:fs';
import { cardFromScheduleEvent, cardFromSummary, parseFeed, parseForm, parseHeadToHead, parseLineups, parseStandings, parseStats, parseSummaryTab } from '../src/server/core/live.ts';
const BASE = 'https://site.api.espn.com/apis/site/v2/sports/soccer';
const j = async (u: string) => (await fetch(u)).json() as any;
const up = (await j(`${BASE}/all/teams/364/schedule?fixture=true`)).events.map(cardFromScheduleEvent).slice(0, 8);
const lists = await Promise.all(['eng.1','uefa.champions','eng.league_cup','eng.fa'].map(s => j(`${BASE}/${s}/teams/364/schedule`).then(d => (d.events??[]).map(cardFromScheduleEvent)).catch(()=>[])));
const results = lists.flat().filter((c:any)=>c.state==='post').sort((a:any,b:any)=>b.kickoff.localeCompare(a.kickoff)).slice(0,5);
const matches: Record<string, unknown> = {};
// Real Premier League table, shown for cup ties (as the app does).
const plTable = parseStandings(await j(`https://site.api.espn.com/apis/v2/sports/soccer/eng.1/standings`));
// Sample predictor league so the Tables tab renders; labelled as sample in the page.
const league = { season: '2026-27', me: null, top: [
  { name: 'sample_kopite', points: 31 }, { name: 'sample_redmen', points: 28 }, { name: 'sample_ynwa', points: 26 },
  { name: 'sample_anfield', points: 22 }, { name: 'sample_boot_room', points: 19 } ] };
const teamIds = new Set<string>();
for (const c of [...up, ...results]) {
  const d = await j(`${BASE}/${c.leagueSlug}/summary?event=${c.eventId}`);
  const card = cardFromSummary(c.eventId, c.leagueSlug, d);
  const { stats, possession } = parseStats(d, card.home.id);
  const form = parseForm(d);
  const h2h = parseHeadToHead(d);
  h2h.forEach((g: any) => { teamIds.add(g.home.id); teamIds.add(g.away.id); });
  form.forEach((t: any) => t.games.forEach((g: any) => g.opponentId && teamIds.add(g.opponentId)));
  teamIds.add(card.home.id); teamIds.add(card.away.id);
  const pre = card.state === 'pre';
  const lineups = parseLineups(d, card.home.id, { [card.home.id]: card.home.color, [card.away.id]: card.away.color });
  // Sample Community Ratings for finished games: XI + subs who came on, deterministic fake averages.
  const lfc = lineups.find((l: any) => /liverpool/i.test(l.team));
  const rated = lfc ? [...lfc.starters, ...lfc.subs.filter((p: any) => p.subbedIn)] : [];
  const players = rated.map((p: any, i: number) => ({ jersey: p.jersey, name: p.name, position: p.position,
    avg: Math.round((5.5 + ((Number(c.eventId) + i * 37) % 35) / 10) * 10) / 10, votes: 120 + ((i * 53) % 90) }));
  const best = [...players].sort((a, b) => b.avg - a.avg)[0];
  const ratings = card.state === 'post' && players.length
    ? { open: true, players, voters: 214, mine: null, motm: best?.jersey ?? null } : null;
  // Sample community numbers so the poll renders; clearly labelled as sample in the page.
  const seed = Number(c.eventId) % 97;
  matches[`${c.leagueSlug}/${c.eventId}`] = {
    type: 'match', card: { ...card, threads: {} }, venue: d.gameInfo?.venue?.fullName ?? '',
    summary: parseSummaryTab(d), feed: parseFeed(d), stats, possession,
    lineups, form, h2h, table: parseStandings(d) ?? plTable,
    features: { ratings: true, predictor: true, table: true }, ratings, pick: { mine: null, points: null }, league,
    prediction: { home: 300 + seed * 3, draw: 80 + seed, away: 50 + (seed % 40), myVote: null, locked: !pre },
    reminded: false, loggedIn: true,
  };
}
for (const c of [...up, ...results]) { teamIds.add(c.home.id); teamIds.add(c.away.id); }
const crests: Record<string, string> = {};
for (const id of teamIds) {
  if (!id) continue;
  const r = await fetch(`https://a.espncdn.com/combiner/i?img=/i/teamlogos/soccer/500/${id}.png&w=80&h=80`);
  if (r.ok) crests[id] = 'data:image/png;base64,' + Buffer.from(await r.arrayBuffer()).toString('base64');
}
const snap = { takenAt: new Date().toISOString(), scoreboard: { type: 'scoreboard', results, upcoming: up, anyLive: false }, matches, crests };
fs.writeFileSync(process.argv[2]!, JSON.stringify(snap));
console.log('matches', Object.keys(matches).length, 'crests', Object.keys(crests).length, 'bytes', JSON.stringify(snap).length);
