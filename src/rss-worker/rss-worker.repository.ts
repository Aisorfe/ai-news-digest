import { Injectable } from '@nestjs/common';
import {
  and,
  asc,
  eq,
  exists,
  inArray,
  lte,
  gt,
  notExists,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { DatabaseService } from '../database/database.service';
import {
  articles,
  queryArticles,
  searchQueries,
  topicSearchQueries,
  userTopics,
} from '../database/schema';
import type { DueSearchQuery, RssPollResult } from './rss-worker.types';

@Injectable()
export class RssWorkerRepository {
  constructor(private readonly database: DatabaseService) {}

  async findDue(limit: number, sources: string[]): Promise<DueSearchQuery[]> {
    if (!sources.length) return [];
    const cooldown = alias(searchQueries, 'source_cooldown');
    return this.database.db
      .select({
        id: searchQueries.id,
        source: searchQueries.source,
        queryText: searchQueries.queryText,
        sourceParams: searchQueries.sourceParams,
        consecutiveFailures: searchQueries.consecutiveFailures,
        isCore: sql<boolean>`bool_or(${topicSearchQueries.priority} = 'core')`,
      })
      .from(searchQueries)
      .innerJoin(
        topicSearchQueries,
        eq(topicSearchQueries.searchQueryId, searchQueries.id),
      )
      .where(
        and(
          lte(searchQueries.nextPollAt, sql`now()`),
          inArray(searchQueries.source, sources),
          notExists(
            this.database.db
              .select({ one: sql`1` })
              .from(cooldown)
              .where(
                and(
                  eq(cooldown.source, searchQueries.source),
                  eq(cooldown.lastHttpStatus, 429),
                  gt(cooldown.nextPollAt, sql`now()`),
                ),
              ),
          ),
          exists(
            this.database.db
              .select({ one: sql`1` })
              .from(userTopics)
              .where(eq(userTopics.topicId, topicSearchQueries.topicId)),
          ),
        ),
      )
      .groupBy(searchQueries.id)
      .orderBy(asc(searchQueries.nextPollAt), asc(searchQueries.id))
      .limit(limit);
  }

  async saveSuccess(
    query: DueSearchQuery,
    poll: RssPollResult,
    intervalMs: number,
  ) {
    return this.database.db.transaction(async (tx) => {
      let created = 0;
      let linked = 0;
      for (const article of [...poll.articles].sort((a, b) =>
        a.canonicalUrl < b.canonicalUrl
          ? -1
          : a.canonicalUrl > b.canonicalUrl
            ? 1
            : 0,
      )) {
        const [inserted] = await tx
          .insert(articles)
          .values(article)
          .onConflictDoNothing({ target: articles.canonicalUrl })
          .returning({ id: articles.id });
        if (inserted) created++;
        const row =
          inserted ??
          (
            await tx
              .select({ id: articles.id })
              .from(articles)
              .where(eq(articles.canonicalUrl, article.canonicalUrl))
              .limit(1)
          )[0];
        if (!row) throw new Error('Article upsert returned no row');
        const links = await tx
          .insert(queryArticles)
          .values({ searchQueryId: query.id, articleId: row.id })
          .onConflictDoNothing()
          .returning({ articleId: queryArticles.articleId });
        linked += links.length;
      }
      const updated = await tx
        .update(searchQueries)
        .set({
          lastPolledAt: sql`now()`,
          lastSuccessAt: sql`now()`,
          lastHttpStatus: poll.httpStatus,
          consecutiveFailures: 0,
          nextPollAt: sql`now() + (${intervalMs} * interval '1 millisecond')`,
        })
        .where(eq(searchQueries.id, query.id))
        .returning({ id: searchQueries.id });
      if (!updated.length)
        throw new Error('Search query was deleted during the RSS poll');
      return { created, linked };
    });
  }

  async saveFailure(
    query: DueSearchQuery,
    status: number | null,
    retryAt: Date,
    sourcePausedUntil?: Date,
  ) {
    await this.database.db.transaction(async (tx) => {
      await tx
        .update(searchQueries)
        .set({
          lastPolledAt: sql`now()`,
          lastHttpStatus: status,
          consecutiveFailures: sql`${searchQueries.consecutiveFailures} + 1`,
          nextPollAt: retryAt,
        })
        .where(eq(searchQueries.id, query.id));
      if (sourcePausedUntil) {
        await tx
          .update(searchQueries)
          .set({
            nextPollAt: sql`greatest(${searchQueries.nextPollAt}, ${sourcePausedUntil}::timestamptz)`,
          })
          .where(eq(searchQueries.source, query.source));
      }
    });
  }
}
