import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import type {
  ArticleProcessingResult,
  ClaimedArticle,
} from './article-processing.types';

@Injectable()
export class ArticleProcessingRepository {
  constructor(private readonly database: DatabaseService) {}

  async claim(limit: number, leaseMs: number): Promise<ClaimedArticle[]> {
    const result = await this.database.db.execute<ClaimedArticle>(sql`
      WITH candidates AS (
        SELECT id
        FROM articles
        WHERE processing_status = 'pending'
           OR (
             processing_status = 'processing'
             AND updated_at <= now() - (${leaseMs} * interval '1 millisecond')
           )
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
                article.updated_at::text AS "leaseToken"
    `);
    return result.rows;
  }

  async complete(
    article: ClaimedArticle,
    output: ArticleProcessingResult,
  ): Promise<boolean> {
    const result = await this.database.db.execute<{ id: string }>(sql`
      UPDATE articles
      SET extracted_text = ${output.extractedText},
          structured_content = ${output.structuredContent ?? null},
          processing_status = 'processed',
          last_error = NULL,
          updated_at = clock_timestamp()
      WHERE id = ${article.id}::uuid
        AND processing_status = 'processing'
        AND updated_at = ${article.leaseToken}::timestamptz
      RETURNING id
    `);
    return result.rows.length === 1;
  }

  async finishWithoutText(
    article: ClaimedArticle,
    status: 'failed' | 'skipped',
    reason: string,
  ): Promise<boolean> {
    const result = await this.database.db.execute<{ id: string }>(sql`
      UPDATE articles
      SET processing_status = ${status},
          last_error = ${reason},
          updated_at = clock_timestamp()
      WHERE id = ${article.id}::uuid
        AND processing_status = 'processing'
        AND updated_at = ${article.leaseToken}::timestamptz
      RETURNING id
    `);
    return result.rows.length === 1;
  }
}
