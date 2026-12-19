import {
  BadRequestException,
  Controller,
  Get,
  Header,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, sql } from 'drizzle-orm';
import { open } from 'node:fs/promises';
import { AuthGuard, CurrentUser } from './auth/auth';
import type { AuthenticatedUser } from './auth/authenticated-user';
import { DatabaseService } from './database/database.service';
import { topics, users, userTopics } from './database/schema';
import { readWorkerLlmUsage } from './worker-llm-usage';

type RssStatusRow = {
  source: string;
  activeQueries: number;
  dueQueries: number;
  nextPollAt: string | null;
  lastPolledAt: string | null;
  lastSuccessAt: string | null;
  pausedUntil: string | null;
};

function isoDate(value: string | null) {
  return value === null ? null : new Date(value).toISOString();
}

async function readWorkerActivity() {
  const file = await open('logs/rss-worker.log', 'r').catch(() => null);
  if (!file) return { available: false, lastActivityAt: null };
  try {
    const { size } = await file.stat();
    const buffer = Buffer.alloc(Math.min(size, 256 * 1024));
    const { bytesRead } = await file.read(
      buffer,
      0,
      buffer.length,
      size - buffer.length,
    );
    const lines = buffer.subarray(0, bytesRead).toString('utf8').split('\n');
    let lastActivityAt: string | null = null;
    for (const line of lines.reverse()) {
      try {
        const timestamp: unknown = JSON.parse(line).timestamp;
        if (typeof timestamp === 'number' && Number.isFinite(timestamp)) {
          lastActivityAt = new Date(timestamp).toISOString();
          break;
        }
      } catch {
        // A log line can be partial when the worker is appending.
      }
    }
    return { available: true, lastActivityAt };
  } finally {
    await file.close();
  }
}

function parsePeriod(from: unknown, to: unknown) {
  if (from === undefined && to === undefined) return null;
  const iso =
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
  if (
    typeof from !== 'string' ||
    typeof to !== 'string' ||
    !iso.test(from) ||
    !iso.test(to)
  ) {
    throw new BadRequestException(
      'Provide both from and to as ISO timestamps with a timezone',
    );
  }
  const start = Date.parse(from);
  const end = Date.parse(to);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
    throw new BadRequestException('from must be earlier than to');
  }
  return { start, end };
}

@Controller('worker/status')
@UseGuards(AuthGuard)
export class WorkerStatusController {
  constructor(
    private readonly database: DatabaseService,
    private readonly config: ConfigService,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async status(
    @CurrentUser() user: AuthenticatedUser,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const period = parsePeriod(from, to);
    const rankingFlag = this.config.get<boolean | string>(
      'RSS_ARTICLE_RANKING_ENABLED',
    );
    const rankingEnabled = rankingFlag === true || rankingFlag === 'true';
    const [activity, rss, articles, rankingTopics, llmUsage] =
      await Promise.all([
        readWorkerActivity(),
        this.database.db.execute<RssStatusRow>(sql`
        SELECT q.source,
          count(*) FILTER (WHERE q.active)::int AS "activeQueries",
          count(*) FILTER (WHERE q.active AND q.next_poll_at <= now())::int AS "dueQueries",
          min(q.next_poll_at) FILTER (WHERE q.active) AS "nextPollAt",
          max(q.last_polled_at) AS "lastPolledAt",
          max(q.last_success_at) AS "lastSuccessAt",
          max(q.next_poll_at) FILTER (
            WHERE q.last_http_status = 429 AND q.next_poll_at > now()
          ) AS "pausedUntil"
        FROM (
          SELECT sq.*, EXISTS (
            SELECT 1 FROM topic_search_queries tsq
            JOIN user_topics ut ON ut.topic_id = tsq.topic_id
            WHERE tsq.search_query_id = sq.id
          ) AS active
          FROM search_queries sq
        ) q
        GROUP BY q.source
        ORDER BY q.source
      `),
        this.database.db.execute<{ status: string; count: number }>(sql`
        SELECT processing_status AS status, count(*)::int AS count
        FROM articles GROUP BY processing_status
      `),
        this.database.db
          .select({
            topicId: topics.id,
            topic: topics.topicText,
            lastRankedAt: topics.lastArticleRankingAt,
            nextRankingAt: topics.nextArticleRankingAt,
          })
          .from(users)
          .innerJoin(userTopics, eq(userTopics.userId, users.id))
          .innerJoin(topics, eq(topics.id, userTopics.topicId))
          .where(
            and(
              eq(users.authIssuer, user.iss),
              eq(users.authSubject, user.sub),
            ),
          )
          .orderBy(topics.topicText, topics.id),
        period
          ? readWorkerLlmUsage(this.database.db, period.start, period.end)
          : undefined,
      ]);

    return {
      checkedAt: new Date().toISOString(),
      activity,
      rss: rss.rows.map((row) => ({
        ...row,
        nextPollAt: isoDate(row.nextPollAt),
        lastPolledAt: isoDate(row.lastPolledAt),
        lastSuccessAt: isoDate(row.lastSuccessAt),
        rateLimited: row.pausedUntil !== null,
        pausedUntil: isoDate(row.pausedUntil),
      })),
      articles: {
        pending: 0,
        processing: 0,
        processed: 0,
        failed: 0,
        skipped: 0,
        ...Object.fromEntries(
          articles.rows.map(({ status, count }) => [status, count]),
        ),
      },
      ranking: {
        enabled: rankingEnabled,
        topics: rankingTopics.map(({ nextRankingAt, ...topic }) => ({
          ...topic,
          nextRankingAt: rankingEnabled ? nextRankingAt : null,
        })),
      },
      ...(llmUsage && { llmUsage }),
    };
  }
}
