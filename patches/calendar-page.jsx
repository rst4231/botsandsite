import React from 'react';
import { getCache } from '@vercel/functions';
import { loadRuntimeContentIssue } from '../lib/runtime-content-issue.mjs';
import { listQueuePosts } from '../lib/content-queue-client.mjs';
import PublicationCalendarClient from './publication-calendar-client.jsx';
import {
  buildPublicationCalendar,
  calendarPreparedPreview,
  nextPublication,
} from '../lib/publication-calendar.mjs';
import './publication-calendar.css';

export const dynamic = 'force-dynamic';

const cache = getCache({ namespace: 'traffic-news-v4' });

async function addPreparedContent(items) {
  const scheduled = items.filter((item) => item.scheduled);
  let queueByDate = new Map();
  if (scheduled.length) {
    try {
      const queueItems = await listQueuePosts({
        from: scheduled[0].dateKey,
        to: scheduled[scheduled.length - 1].dateKey,
      });
      queueByDate = new Map(queueItems.map((item) => [item.dateKey, item]));
    } catch (error) {
      console.error('PUBLICATION_CALENDAR_QUEUE_READ_ERROR', error instanceof Error ? error.message : String(error));
    }
  }

  const pairs = await Promise.all(scheduled.map(async (item) => {
    try {
      const cachedPrepared = await cache.get(`prepared-content:${item.dateKey}`);
      const queuedPrepared = queueByDate.get(item.dateKey) || null;
      const durableFallback = cachedPrepared || queuedPrepared ? null : await loadRuntimeContentIssue(item.dateKey);
      const prepared = cachedPrepared || queuedPrepared || durableFallback?.item || null;
      return [item.dateKey, calendarPreparedPreview(prepared)];
    } catch (error) {
      console.error('PUBLICATION_CALENDAR_PREPARED_READ_ERROR', item.dateKey, error);
      return [item.dateKey, null];
    }
  }));
  const preparedByDate = new Map(pairs);
  return items.map((item) => {
    const preparedContent = preparedByDate.get(item.dateKey) || null;
    const queuedItem = queueByDate.get(item.dateKey);
    const occupiedByOtherPost = item.kind === 'guides' && queuedItem && queuedItem.description !== 'monthly-guides';
    return {
      ...item,
      ...(occupiedByOtherPost ? { kind: 'events', label: 'Запланированный пост' } : {}),
      preparedTitle: preparedContent?.title || null,
      preparedContent,
    };
  });
}

export default async function Page() {
  const now = new Date();
  const items = await addPreparedContent(buildPublicationCalendar(now, 30));
  const next = nextPublication(items, now);
  return (
    <>
      <title>Помощник</title>
      <main className="publication-calendar-page">
        <PublicationCalendarClient items={items} next={next} />
      </main>
    </>
  );
}
