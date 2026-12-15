import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DatabaseService } from '../../database/database.service';
import { ARTICLE_EMBEDDING_DIMENSIONS } from './article-summary.embedder';

export interface SimilarEventMatch {
  id: string;
  title: string;
  summaryShort: string | null;
  summaryStandard: string | null;
  version: number;
  occurredAt: Date | null;
  similarity: number;
}

interface RawSimilarEventMatch extends Record<string, unknown> {
  id: string;
  title: string;
  summaryShort: string | null;
  summaryStandard: string | null;
  version: number;
  occurredAt: Date | string | null;
  similarity: number | string;
}

@Injectable()
export class EventSimilarityRepository {
  constructor(private readonly database: DatabaseService) {}

  async findNearest(
    embedding: number[],
    limit = 5,
  ): Promise<SimilarEventMatch[]> {
    if (
      embedding.length !== ARTICLE_EMBEDDING_DIMENSIONS ||
      embedding.some((value) => !Number.isFinite(value))
    )
      throw new Error(
        `Expected a ${ARTICLE_EMBEDDING_DIMENSIONS}-dimensional embedding`,
      );
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      throw new Error('Similarity search limit must be between 1 and 100');
    const literal = `[${embedding.join(',')}]`;
    const result = await this.database.db.execute<RawSimilarEventMatch>(sql`
      WITH compatible_events AS MATERIALIZED (
        SELECT id,
               title,
               summary_short,
               summary_standard,
               version,
               occurred_at,
               embedding
        FROM events
        WHERE embedding IS NOT NULL
          AND vector_dims(embedding) = ${ARTICLE_EMBEDDING_DIMENSIONS}
      ),
      scored_events AS (
        SELECT id,
               title,
               summary_short,
               summary_standard,
               version,
               occurred_at,
               embedding <=> ${literal}::vector AS distance
        FROM compatible_events
      )
      SELECT id,
             title,
             summary_short AS "summaryShort",
             summary_standard AS "summaryStandard",
             version,
             occurred_at AS "occurredAt",
             1 - distance AS similarity
      FROM scored_events
      WHERE distance IS NOT NULL
      ORDER BY distance, id
      LIMIT ${limit}
    `);
    return result.rows.map((event) => ({
      id: event.id,
      title: event.title,
      summaryShort: event.summaryShort,
      summaryStandard: event.summaryStandard,
      version: event.version,
      occurredAt: event.occurredAt ? databaseTimestamp(event.occurredAt) : null,
      similarity: numeric(event.similarity),
    }));
  }
}

function databaseTimestamp(value: Date | string): Date {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime()))
    throw new Error('Event has an invalid occurrence timestamp');
  return parsed;
}

function numeric(value: number | string) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed))
    throw new Error('Event similarity is not a finite number');
  return parsed;
}
