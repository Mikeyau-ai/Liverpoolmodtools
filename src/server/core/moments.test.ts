import assert from 'node:assert/strict';
import { test } from 'node:test';
import { momentBetween } from '../../shared/moments.ts';

type Snapshot = Parameters<typeof momentBetween>[0];

/** Brentford v Liverpool at a given state and score. */
function at(
  state: string,
  home: string,
  away: string,
  extra: Partial<Snapshot> = {},
  winner?: 'home' | 'away'
): Snapshot {
  const team = (id: string, name: string, abbr: string, score: string, won: boolean) => ({
    id,
    name,
    abbr,
    color: 'c8102e',
    score,
    ...(won && { winner: true }),
  });
  return {
    card: {
      eventId: '1',
      leagueSlug: 'eng.1',
      competition: '',
      kickoff: '2026-10-18T15:30:00Z',
      state,
      statusDetail: '',
      threads: {},
      home: team('337', 'Brentford', 'BRE', home, winner === 'home'),
      away: team('364', 'Liverpool', 'LIV', away, winner === 'away'),
    },
    summary: [],
    features: { ratings: true, predictor: false, table: true, goalAnimations: true, startEndAnimations: true },
    kickoffSideways: false,
    ...extra,
  };
}
const goal = (text: string) => ({ summary: [{ minute: "67'", text, kind: 'goal', team: '' }] });

void test('kick-off, spinning the way agreed before it', () => {
  assert.deepEqual(momentBetween(at('pre', '', '', { kickoffSideways: true }), at('in', '0', '0')), {
    type: 'kickoff',
    sideways: true,
  });
});

void test('nothing happened', () => {
  for (const s of ['pre', 'in', 'post']) assert.equal(momentBetween(at(s, '1', '1'), at(s, '1', '1')), null);
  assert.equal(momentBetween(at('in', '1', '1'), at('in', '1', '0')), null); // ruled out by VAR
});

void test('goals name the scorer once ESPN has', () => {
  const before = at('in', '1', '1', goal('Thiago (BRE) 1–1'));
  const named = momentBetween(before, at('in', '1', '2', goal('Isak (LIV) 1–2')));
  assert.deepEqual(named, { type: 'goal', lfc: true, name: 'Isak', score: '1 – 2', color: 'c8102e' });
  const late = momentBetween(before, at('in', '1', '2', goal('Thiago (BRE) 1–1')));
  assert.equal(late?.type === 'goal' && late.name, 'Liverpool');
  const theirs = momentBetween(before, at('in', '2', '1', goal('Thiago (BRE) 2–1')));
  assert.deepEqual(theirs, { type: 'goal', lfc: false, name: 'Thiago (BRE)', score: '2 – 1', color: 'c8102e' });
});

void test('full time: win, loss, draw, penalties', () => {
  const title = (m: ReturnType<typeof momentBetween>) => m?.type === 'fulltime' && [m.title, m.lfc, m.crests];
  assert.deepEqual(title(momentBetween(at('in', '1', '2'), at('post', '1', '2', {}, 'away'))), [
    'LIVERPOOL WIN!',
    true,
    ['364'],
  ]);
  assert.deepEqual(title(momentBetween(at('in', '2', '1'), at('post', '2', '1', {}, 'home'))), [
    'Brentford win',
    false,
    ['337'],
  ]);
  assert.deepEqual(title(momentBetween(at('in', '1', '1'), at('post', '1', '1'))), ['Draw', false, ['337', '364']]);
  assert.deepEqual(title(momentBetween(at('in', '1', '1'), at('post', '1', '1', {}, 'away'))), [
    'LIVERPOOL WIN ON PENS!',
    true,
    ['364'],
  ]);
});

void test('an abandoned match gets no full time', () => {
  const after = at('post', '0', '0');
  after.card.statusDetail = 'Abandoned';
  assert.equal(momentBetween(at('in', '0', '0'), after), null);
});

void test('mods can switch each kind off', () => {
  const off = { features: { ...at('in', '0', '0').features, goalAnimations: false, startEndAnimations: false } };
  assert.equal(momentBetween(at('pre', '', '', off), at('in', '0', '0', off)), null);
  assert.equal(momentBetween(at('in', '0', '0', off), at('in', '0', '1', off)), null);
  assert.equal(momentBetween(at('in', '0', '1', off), at('post', '0', '1', off)), null);
});
