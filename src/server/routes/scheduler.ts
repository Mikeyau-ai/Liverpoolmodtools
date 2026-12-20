import { Hono } from 'hono';
import type { TaskRequest, TaskResponse } from '@devvit/web/server';
import {
  liveUpdate,
  log,
  pollForFullTime,
  postThread,
  runMatchdayCheck,
  sendReminders,
  unpinThread,
} from '../core/matchday.ts';
import type { ThreadKind } from '../core/templates.ts';

/** Data on every match-day job. Jobs queued by 0.0.8 or older have no token. */
type JobData = { eventId: string; token?: string };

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
    TaskRequest<JobData & { kind: ThreadKind }>
  >();
  if (data?.eventId && data.kind) {
    try {
      await postThread(data.eventId, data.kind, { token: data.token });
    } catch (err) {
      await log(`Posting ${data.kind} FAILED for ${data.eventId}: ${String(err)}`);
    }
  }
  return c.json<TaskResponse>({ status: 'ok' }, 200);
});

/** One-off, self-rescheduling: wait for full time then post the post-match thread. */
schedulerRoutes.post('/post-match-poll', async (c) => {
  const { data } = await c.req.json<TaskRequest<JobData>>();
  if (data?.eventId) {
    try {
      await pollForFullTime(data.eventId, data.token);
    } catch (err) {
      await log(`Full-time poll FAILED for ${data.eventId}: ${String(err)}`);
    }
  }
  return c.json<TaskResponse>({ status: 'ok' }, 200);
});

/** One-off: DM everyone who tapped "Remind Me", ~5 min before kickoff. */
schedulerRoutes.post('/send-reminders', async (c) => {
  const { data } = await c.req.json<TaskRequest<JobData>>();
  if (data?.eventId) {
    try {
      await sendReminders(data.eventId, data.token);
    } catch (err) {
      await log(`Reminders FAILED for ${data.eventId}: ${String(err)}`);
    }
  }
  return c.json<TaskResponse>({ status: 'ok' }, 200);
});

/** One-off: take the pin off a post-match thread some hours after it went up. */
schedulerRoutes.post('/unpin-thread', async (c) => {
  const { data } = await c.req.json<TaskRequest<{ postId: string; goes?: number }>>();
  if (data?.postId) {
    try {
      await unpinThread(data.postId, data.goes);
    } catch (err) {
      await log(`Unpinning FAILED for ${data.postId}: ${String(err)}`);
    }
  }
  return c.json<TaskResponse>({ status: 'ok' }, 200);
});

/** One-off, self-rescheduling: live score block + goal comments in the match thread. */
schedulerRoutes.post('/live-update', async (c) => {
  const { data } = await c.req.json<TaskRequest<JobData>>();
  if (data?.eventId) {
    try {
      await liveUpdate(data.eventId, data.token);
    } catch (err) {
      await log(`Live update FAILED for ${data.eventId}: ${String(err)}`);
    }
  }
  return c.json<TaskResponse>({ status: 'ok' }, 200);
});
