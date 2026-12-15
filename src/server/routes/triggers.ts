import { Hono } from 'hono';
import type {
  OnCommentSubmitRequest,
  OnPostSubmitRequest,
  TriggerResponse,
} from '@devvit/web/shared';
import { checkContent } from '../core/filter.ts';
import { log, runMatchdayCheck } from '../core/matchday.ts';

/** App lifecycle triggers. */
export const triggers = new Hono();

/** Runs a matchday check straight away so a fixture today isn't missed until the next cron. */
async function initialCheck(reason: string): Promise<void> {
  try {
    await runMatchdayCheck();
  } catch (err) {
    await log(`Matchday check on ${reason} FAILED: ${String(err)}`);
  }
}

triggers.post('/on-app-install', async (c) => {
  await initialCheck('install');
  return c.json<TriggerResponse>({ status: 'success' }, 200);
});

triggers.post('/on-app-upgrade', async (c) => {
  await initialCheck('upgrade');
  return c.json<TriggerResponse>({ status: 'success' }, 200);
});

/** Word filter: check new posts (title + body). */
triggers.post('/on-post-submit', async (c) => {
  const { post, author } = await c.req.json<OnPostSubmitRequest>();
  if (post?.id) {
    await checkContent({
      kind: 'post',
      id: post.id,
      text: `${post.title ?? ''}\n${post.selftext ?? ''}`,
      author: author?.name ?? '',
    });
  }
  return c.json<TriggerResponse>({ status: 'success' }, 200);
});

/** Word filter: check new comments. */
triggers.post('/on-comment-submit', async (c) => {
  const { comment, author } = await c.req.json<OnCommentSubmitRequest>();
  if (comment?.id) {
    await checkContent({
      kind: 'comment',
      id: comment.id,
      text: comment.body ?? '',
      author: author?.name ?? '',
    });
  }
  return c.json<TriggerResponse>({ status: 'success' }, 200);
});
