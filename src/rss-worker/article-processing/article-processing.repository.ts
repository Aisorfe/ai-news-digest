import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DatabaseService } from '../../database/database.service';
import type {
  ArticleCompletionResult,
  ArticleProcessingResult,
  ArticleSummaries,
  ClaimedArticle,
} from './article-processing.types';
import { ARTICLE_EMBEDDING_DIMENSIONS } from './article-summary.embedder';

@Injectable()
export class ArticleProcessingRepository {
  constructor(private readonly database: DatabaseService) {}

  async claim(
    limit: number,
    leaseMs: number,
    rankingEnabled = false,
  ): Promise<ClaimedArticle[]> {
    const result = await this.database.db.execute<{
      id: string;
      canonicalUrl: string;
      title: string;
      publishedAt: Date | string | null;
      leaseToken: string;
      [key: string]: unknown;
    }>(sql`
      WITH candidates AS (
        SELECT id
        FROM articles
        WHERE (
          processing_status = 'pending'
          OR (
            processing_status = 'processing'
            AND updated_at <= now() - (${leaseMs} * interval '1 millisecond')
          )
        )
        ${
          rankingEnabled
            ? sql`AND EXISTS (
          SELECT 1 FROM topic_article_rankings AS ranking
          WHERE ranking.article_id = articles.id AND ranking.selected AND ranking.score IS NOT NULL
        )`
            : sql.empty()
        }
        ORDER BY first_seen_at, id
        FOR UPDATE SKIP LOCKED
        LIMIT ${limit}
      )
      UPDATE articles AS article
      SET processing_status = 'processing',
          last_error = NULL,
          updated_at = clock_timestamp()
      FROM candidates
      WHERE article.id = candidates.id
      RETURNING article.id,
                article.canonical_url AS "canonicalUrl",
                article.title,
                article.published_at AS "publishedAt",
                article.updated_at::text AS "leaseToken"
    `);
    return result.rows.map((article) => ({
      ...article,
      publishedAt: article.publishedAt
        ? databaseTimestamp(article.publishedAt)
        : null,
    }));
  }

  async complete(
    article: ClaimedArticle,
    output: ArticleProcessingResult,
    matchedEventId: string | null = null,
  ): Promise<ArticleCompletionResult> {
    if (
      output.embedding.length !== ARTICLE_EMBEDDING_DIMENSIONS ||
      output.embedding.some((value) => !Number.isFinite(value))
    )
      throw new Error(
        `Expected a ${ARTICLE_EMBEDDING_DIMENSIONS}-dimensional embedding`,
      );
    const embedding = `[${output.embedding.join(',')}]`;
    const result = await this.database.db.execute<{
      id: string;
      eventId: string;
      eventCreated: boolean;
    }>(sql`
      WITH completed AS (
        UPDATE articles
        SET published_at = ${article.publishedAt?.toISOString() ?? null}::timestamptz,
            extracted_text = ${output.extractedText},
            summary_standard = ${output.summaryStandard},
            summary_short = ${output.summaryShort},
            processing_status = 'processed',
            last_error = NULL,
            updated_at = clock_timestamp()
        WHERE id = ${article.id}::uuid
          AND processing_status = 'processing'
          AND updated_at = ${article.leaseToken}::timestamptz
        RETURNING id
      ), created_event AS (
        INSERT INTO events (
          title,
          facts,
          embedding,
          summary_short,
          summary_standard,
          summary_version,
          occurred_at,
          news_type
        )
        SELECT ${output.eventTitle},
               '{}'::jsonb,
               ${embedding}::vector,
               ${output.summaryShort},
               ${output.summaryStandard},
               1,
               ${output.occurredAt?.toISOString() ?? null}::timestamptz,
               ${output.newsType}
        FROM completed
        WHERE ${matchedEventId}::uuid IS NULL
        RETURNING id
      ), selected_event AS (
        SELECT id, true AS "eventCreated"
        FROM created_event
        UNION ALL
        SELECT ${matchedEventId}::uuid, false AS "eventCreated"
        FROM completed
        WHERE ${matchedEventId}::uuid IS NOT NULL
      ), linked AS (
        INSERT INTO event_articles (event_id, article_id)
        SELECT selected_event.id, completed.id
        FROM completed
        CROSS JOIN selected_event
        ON CONFLICT (event_id, article_id) DO NOTHING
      )
      SELECT completed.id,
             selected_event.id AS "eventId",
             selected_event."eventCreated"
      FROM completed
      CROSS JOIN selected_event
    `);
    const [row] = result.rows;
    return row
      ? {
          saved: true,
          eventId: row.eventId,
          eventCreated: row.eventCreated,
        }
      : { saved: false, eventId: null, eventCreated: false };
  }

  async finishWithoutText(
    article: ClaimedArticle,
    status: 'failed' | 'skipped',
    reason: string,
    extractedText?: string,
    summaries?: ArticleSummaries,
  ): Promise<boolean> {
    const result = await this.database.db.execute<{ id: string }>(sql`
      UPDATE articles
      SET published_at = ${article.publishedAt?.toISOString() ?? null}::timestamptz,
          processing_status = ${status},
          last_error = ${reason},
          extracted_text = COALESCE(${extractedText ?? null}, extracted_text),
          summary_standard = COALESCE(${summaries?.summaryStandard ?? null}, summary_standard),
          summary_short = COALESCE(${summaries?.summaryShort ?? null}, summary_short),
          updated_at = clock_timestamp()
      WHERE id = ${article.id}::uuid
        AND processing_status = 'processing'
        AND updated_at = ${article.leaseToken}::timestamptz
      RETURNING id
    `);
    return result.rows.length === 1;
  }

  async expireStalePending(maxAgeHours: number): Promise<number> {
    const result = await this.database.db.execute<{ id: string }>(sql`
      UPDATE articles
      SET processing_status = 'skipped',
          last_error = 'publication_too_old',
          updated_at = clock_timestamp()
      WHERE processing_status = 'pending'
        AND published_at IS NOT NULL
        AND published_at < now() - (${maxAgeHours} * interval '1 hour')
      RETURNING id
    `);
    return result.rows.length;
  }
}

function databaseTimestamp(value: Date | string): Date {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime()))
    throw new Error('Article has an invalid publication timestamp');
  return parsed;
}
