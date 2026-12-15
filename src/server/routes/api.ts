import { Hono } from 'hono';
import { context, redis } from '@devvit/web/server';
import type {
  ApiError,
  CommunityRatings,
  MatchCenterResponse,
  PostView,
  Prediction,
  PredictionChoice,
  ScoreboardResponse,
  ScorePick,
} from '../../shared/api.ts';
import { getConfig } from '../core/config.ts';
import { getPick, getRatings, submitPick, submitRatings } from '../core/fan.ts';
import { getMatchCenter, getScoreboard, toggleReminder, vote } from '../core/scoreboard.ts';

/**
 * Public endpoints for the web view. Anyone who can see the post can call
 * these, so they only read shared data or change the caller's own vote/reminder.
 */
export const api = new Hono();

const CHOICES: PredictionChoice[] = ['home', 'draw', 'away'];

/** ESPN ids/slugs are short alphanumerics; reject anything else before building URLs. */
const validId = (s: unknown): s is string => typeof s === 'string' && /^[\w.]{1,40}$/.test(s);

/** Which view this post shows (from postData set at creation). */
api.get('/view', (c) => {
  const data = context.postData as PostView | undefined;
  return c.json<PostView>(data?.view === 'match' ? data : { view: 'scoreboard' });
});

api.get('/scoreboard', async (c) => {
  try {
    return c.json<ScoreboardResponse>(await getScoreboard());
  } catch (err) {
    console.error('scoreboard failed', err);
    return c.json<ApiError>({ type: 'error', message: 'Scores unavailable right now' }, 502);
  }
});

api.get('/match/:league/:eventId', async (c) => {
  const { league, eventId } = c.req.param();
  if (!validId(league) || !validId(eventId)) {
    return c.json<ApiError>({ type: 'error', message: 'Bad match id' }, 400);
  }
  try {
    return c.json<MatchCenterResponse>(
      await getMatchCenter(eventId, league, { id: context.userId, name: context.username })
    );
  } catch (err) {
    console.error('match centre failed', err);
    return c.json<ApiError>({ type: 'error', message: 'Match data unavailable right now' }, 502);
  }
});

/** Casts the caller's prediction (first vote sticks). */
api.post('/match/:league/:eventId/predict', async (c) => {
  const { league, eventId } = c.req.param();
  const { choice } = await c.req.json<{ choice?: PredictionChoice }>();
  if (!context.userId) return c.json<ApiError>({ type: 'error', message: 'Log in to vote' }, 401);
  if (!validId(league) || !validId(eventId) || !choice || !CHOICES.includes(choice)) {
    return c.json<ApiError>({ type: 'error', message: 'Bad vote' }, 400);
  }
  // Kickoff comes from ESPN (server side), never from the client.
  const { card } = await getMatchCenter(eventId, league, {});
  return c.json<Prediction>(await vote(eventId, card.kickoff, context.userId, choice));
});

/** Saves the caller's Community Ratings for a finished match (once per match). */
api.post('/match/:league/:eventId/rate', async (c) => {
  const { league, eventId } = c.req.param();
  if (!context.userId) return c.json<ApiError>({ type: 'error', message: 'Log in to rate players' }, 401);
  if (!validId(league) || !validId(eventId)) {
    return c.json<ApiError>({ type: 'error', message: 'Bad match id' }, 400);
  }
  if (!(await getConfig()).communityRatings) {
    return c.json<ApiError>({ type: 'error', message: 'Community Ratings are switched off' }, 403);
  }
  const { ratings } = await c.req.json<{ ratings?: Record<string, unknown> }>();
  // Lineup, match state and kickoff come from ESPN (server side), never from the client.
  const center = await getMatchCenter(eventId, league, {});
  const { kickoff, state } = center.card;
  const error = await submitRatings(eventId, center.lineups, state, kickoff, context.userId, ratings ?? {});
  if (error) return c.json<ApiError>({ type: 'error', message: error }, 400);
  return c.json<CommunityRatings>(await getRatings(eventId, center.lineups, state, kickoff, context.userId));
});

/** Saves the caller's exact-score prediction; also counts it in the Who wins? bars. */
api.post('/match/:league/:eventId/pick', async (c) => {
  const { league, eventId } = c.req.param();
  if (!context.userId || !context.username) {
    return c.json<ApiError>({ type: 'error', message: 'Log in to predict' }, 401);
  }
  if (!validId(league) || !validId(eventId)) {
    return c.json<ApiError>({ type: 'error', message: 'Bad match id' }, 400);
  }
  if (!(await getConfig()).scorePredictor) {
    return c.json<ApiError>({ type: 'error', message: 'The score predictor is switched off' }, 403);
  }
  const { pick } = await c.req.json<{ pick?: string }>();
  const { card } = await getMatchCenter(eventId, league, {});
  const error = await submitPick(eventId, card.kickoff, context.userId, context.username, String(pick ?? ''));
  if (error) return c.json<ApiError>({ type: 'error', message: error }, 400);
  const [h, a] = String(pick).split('-').map(Number) as [number, number];
  const choice: PredictionChoice = h > a ? 'home' : h < a ? 'away' : 'draw';
  const prediction = await vote(eventId, card.kickoff, context.userId, choice);
  return c.json<{ pick: ScorePick; prediction: Prediction }>({
    pick: await getPick(eventId, context.userId),
    prediction,
  });
});

/** Toggles the caller's kickoff reminder DM. */
api.post('/match/:league/:eventId/remind', async (c) => {
  const { league, eventId } = c.req.param();
  if (!context.username) return c.json<ApiError>({ type: 'error', message: 'Log in for reminders' }, 401);
  if (!validId(league) || !validId(eventId)) {
    return c.json<ApiError>({ type: 'error', message: 'Bad match id' }, 400);
  }
  const { card } = await getMatchCenter(eventId, league, {});
  return c.json<{ reminded: boolean }>({
    reminded: await toggleReminder(eventId, card.kickoff, context.username),
  });
});

/**
 * Team crest proxy. Web views can't load external images (CSP), so we fetch
 * the crest from ESPN once, keep it in Redis for 30 days, and return it as a
 * data URI. JSON (not a raw image) because the client must load it with
 * fetch(): a plain <img src> request doesn't carry the Devvit request context.
 */
api.get('/crest/:teamId', async (c) => {
  const { teamId } = c.req.param();
  if (!/^\d{1,8}$/.test(teamId)) {
    return c.json<ApiError>({ type: 'error', message: 'Bad team id' }, 400);
  }
  try {
    const key = `lfc:crest:${teamId}`;
    let b64 = await redis.get(key);
    if (!b64) {
      const res = await fetch(
        `https://a.espncdn.com/combiner/i?img=/i/teamlogos/soccer/500/${teamId}.png&w=80&h=80`
      );
      if (!res.ok) return c.json<ApiError>({ type: 'error', message: 'No crest' }, 404);
      b64 = Buffer.from(await res.arrayBuffer()).toString('base64');
      await redis.set(key, b64, { expiration: new Date(Date.now() + 30 * 86_400_000) });
    }
    return c.json({ dataUri: `data:image/png;base64,${b64}` }, 200);
  } catch (err) {
    console.error('crest failed', teamId, err);
    return c.json<ApiError>({ type: 'error', message: String(err) }, 500);
  }
});
