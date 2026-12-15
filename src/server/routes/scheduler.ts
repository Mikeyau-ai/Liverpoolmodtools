import { Hono } from 'hono';
import type { TaskRequest, TaskResponse } from '@devvit/web/server';
import {
  liveUpdate,
  log,
  pollForFullTime,
  postThread,
  runMatchdayCheck,
  sendReminders,
} from '../core/matchday.ts';
import type { ThreadKind } from '../core/templates.ts';

/** Scheduler task handlers (paths match `scheduler.tasks` in devvit.json). */
export const schedulerRoutes = new Hono();

/** Periodic cron: find fixtures on ESPN and schedule their threads. */
schedulerRoutes.post('/matchday-check', async (c) => {
  try {
    await runMatchdayCheck();
  } catch (err) {
    await log(`Matchday check FAILED: ${String(err)}`);
  }
  return c.json<TaskResponse>({ status: 'ok' }, 200);
});

/** One-off: post the pre-match or match thread for a fixture. */
schedulerRoutes.post('/post-thread', async (c) => {
  const { data } = await c.req.json<
    TaskRequest<{ eventId: string; kind: ThreadKind }>
  >();
  if (data?.eventId && data.kind) await postThread(data.eventId, data.kind);
  return c.json<TaskResponse>({ status: 'ok' }, 200);
});

/** One-off, self-rescheduling: wait for full time then post the post-match thread. */
schedulerRoutes.post('/post-match-poll', async (c) => {
  const { data } = await c.req.json<TaskRequest<{ eventId: string }>>();
  if (data?.eventId) {
    try {
      await pollForFullTime(data.eventId);
    } catch (err) {
      await log(`Full-time poll FAILED for ${data.eventId}: ${String(err)}`);
    }
  }
  return c.json<TaskResponse>({ status: 'ok' }, 200);
});

/** One-off: DM everyone who tapped "Remind Me", ~5 min before kickoff. */
schedulerRoutes.post('/send-reminders', async (c) => {
  const { data } = await c.req.json<TaskRequest<{ eventId: string }>>();
  if (data?.eventId) {
    try {
      await sendReminders(data.eventId);
    } catch (err) {
      await log(`Reminders FAILED for ${data.eventId}: ${String(err)}`);
    }
  }
  return c.json<TaskResponse>({ status: 'ok' }, 200);
});

/** One-off, self-rescheduling: live score block + goal comments in the match thread. */
schedulerRoutes.post('/live-update', async (c) => {
  const { data } = await c.req.json<TaskRequest<{ eventId: string }>>();
  if (data?.eventId) {
    try {
      await liveUpdate(data.eventId);
    } catch (err) {
      await log(`Live update FAILED for ${data.eventId}: ${String(err)}`);
    }
  }
  return c.json<TaskResponse>({ status: 'ok' }, 200);
});
