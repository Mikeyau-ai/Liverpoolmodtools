/** Unit tests for the pure fan-feature rules: predictor points, seasons, MOTM, live text. */
/* eslint-disable @typescript-eslint/no-floating-promises -- node:test registers tests; the returned promise is not needed */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MatchDetails } from './espn.ts';
import {
  eventComment,
  eventKey,
  isValidPick,
  liveBlock,
  pickMotm,
  pointsFor,
  seasonOf,
} from './fanrules.ts';

/** A live match: Liverpool 2-1 Chelsea, one red card. */
const live: MatchDetails = {
  eventId: '1',
  leagueSlug: 'eng.1',
  competition: 'Premier League',
  kickoff: '2026-10-28T20:00:00.000Z',
  home: 'Liverpool',
  away: 'Chelsea',
  venue: 'Anfield',
  statusName: 'STATUS_SECOND_HALF',
  homeScore: '2',
  awayScore: '1',
  state: 'in',
  completed: false,
  statusDetail: "67'",
  goals: [
    { minute: "12'", type: 'Goal', team: 'Liverpool', players: ['Salah'] },
    { minute: "40'", type: 'Penalty - Scored', team: 'Chelsea', players: ['Palmer'] },
    { minute: "55'", type: 'Own Goal', team: 'Liverpool', players: ['Colwill'] },
  ],
  redCards: [{ minute: "60'", type: 'Red Card', team: 'Chelsea', players: ['Caicedo'] }],
  lineups: [],
};

test('predictor points: exact 3, right result 1, wrong 0', () => {
  assert.equal(pointsFor('2-1', 2, 1), 3);
  assert.equal(pointsFor('3-0', 2, 1), 1);
  assert.equal(pointsFor('1-1', 0, 0), 1); // draw predicted, different draw
  assert.equal(pointsFor('0-2', 2, 1), 0);
  assert.equal(pointsFor('junk', 2, 1), 0);
  assert.ok(isValidPick('9-0'));
  assert.ok(!isValidPick('10-0'));
  assert.ok(!isValidPick('2:1'));
});

test('season boundary is July', () => {
  assert.equal(seasonOf('2026-10-28T20:00:00Z'), '2026-27');
  assert.equal(seasonOf('2027-05-20T15:00:00Z'), '2026-27');
  assert.equal(seasonOf('2027-07-01T12:00:00Z'), '2027-28');
});

test('Man of the Match needs votes from a third of raters', () => {
  const players = [
    { jersey: '11', sum: 85, votes: 10 }, // 8.5
    { jersey: '45', sum: 10, votes: 1 }, // 10 from one fan: not enough votes
    { jersey: '8', sum: 70, votes: 10 }, // 7.0
  ];
  assert.equal(pickMotm(players, 10), '11');
  assert.equal(pickMotm([], 0), null);
});

test('live block and event comments read naturally', () => {
  const block = liveBlock(live);
  assert.match(block, /🔴 LIVE: Liverpool 2-1 Chelsea \(67'\)/);
  assert.match(block, /12' Salah \(Liverpool\)/);
  assert.match(block, /Red cards:\*\* 60' Caicedo/);
  assert.match(liveBlock({ ...live, completed: true }), /^## FULL TIME: Liverpool 2-1 Chelsea/);

  assert.match(eventComment(live.goals[0]!, live), /^⚽ \*\*GOAL!\*\* 12' Salah for Liverpool/);
  assert.match(eventComment(live.goals[1]!, live), /Palmer \(penalty\)/);
  assert.match(eventComment(live.goals[2]!, live), /Colwill \(own goal\)/);
  assert.match(eventComment(live.redCards[0]!, live), /^🟥 \*\*RED CARD\*\* 60' Caicedo/);
  assert.notEqual(eventKey(live.goals[0]!), eventKey(live.goals[1]!));
});
