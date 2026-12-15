import { BeforeApplicationShutdown, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, exists, gte, lte, notExists, sql } from 'drizzle-orm';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseService } from '../../database/database.service';
import {
  articles,
  queryArticles,
  topicArticleRankings,
  topics,
  topicSearchQueries,
  userTopics,
} from '../../database/schema';
import { RouterAiLlmClient } from '../../llm/routerai-llm.client';
import { trackLlmCall } from '../../llm/llm-usage';
import { TOPIC_RANKING_WAIT_FOR_RSS_MS } from '../../topics/ranking-schedule';
import { ARTICLE_RANKING_SYSTEM_PROMPT } from './ranking.prompt';
import { rssWorkerSettings } from '../rss-worker.config';

@Injectable()
export class RankingService implements BeforeApplicationShutdown {
  private readonly logger = new Logger(RankingService.name);
  private readonly settings;
  private readonly client;
  private readonly abort = new AbortController();
  private loop?: Promise<void>;

  constructor(
    config: ConfigService,
    private readonly database: DatabaseService,
  ) {
    this.settings = rssWorkerSettings(config);
    this.client = new RouterAiLlmClient(config);
  }

  run() {
    if (!this.settings.RSS_ARTICLE_RANKING_ENABLED) return Promise.resolve();
    return (this.loop ??= this.runLoop());
  }

  private async runLoop() {
    while (!this.abort.signal.aborted) {
      try {
        if (await this.rankNextTopic()) continue;
      } catch {
        this.logger.error('Could not persist topic article ranking');
      }
      await delay(this.settings.RSS_WORKER_CYCLE_MS, undefined, {
        signal: this.abort.signal,
      }).catch(() => undefined);
    }
  }

  private rankNextTopic() {
    return this.database.db
      .transaction(async (tx) => {
        const [topic] = await tx
          .select({
            id: topics.id,
            text: topics.topicText,
          })
          .from(topics)
          .where(
            and(
              lte(topics.nextArticleRankingAt, sql`now()`),
              exists(
                tx
                  .select({ one: sql`1` })
                  .from(userTopics)
                  .where(eq(userTopics.topicId, topics.id)),
              ),
            ),
          )
          .orderBy(topics.nextArticleRankingAt, topics.id)
          .limit(1)
          .for('no key update', { skipLocked: true });
        if (!topic) return false;

        const candidates = await tx
          .selectDistinct({
            id: articles.id,
            title: articles.title,
            hasSummary: sql<boolean>`coalesce(btrim(${articles.summaryStandard}) <> '', false) AND ${articles.processingStatus} = 'processed'`,
          })
          .from(topicSearchQueries)
          .innerJoin(
            queryArticles,
            eq(queryArticles.searchQueryId, topicSearchQueries.searchQueryId),
          )
          .innerJoin(articles, eq(articles.id, queryArticles.articleId))
          .where(
            and(
              eq(topicSearchQueries.topicId, topic.id),
              gte(
                articles.publishedAt,
                sql`now() - (${this.settings.RSS_ARTICLE_MAX_AGE_HOURS} * interval '1 hour')`,
              ),
              lte(articles.publishedAt, sql`now()`),
              notExists(
                tx
                  .select({ one: sql`1` })
                  .from(topicArticleRankings)
                  .where(
                    and(
                      eq(topicArticleRankings.topicId, topic.id),
                      eq(topicArticleRankings.articleId, articles.id),
                    ),
                  ),
              ),
            ),
          )
          .orderBy(articles.id);

        const newCount = candidates.length;
        let selected = new Set<string>();
        let outcome = 'success';
        if (newCount) {
          const limit = Math.min(
            newCount,
            Math.max(
              this.settings.RSS_ARTICLE_RANKING_MIN_LIMIT,
              Math.ceil(newCount * 0.2),
            ),
          );
          try {
            const result = await trackLlmCall(
              this.logger,
              tx,
              'ranking',
              (onCompletion) =>
                this.client.completeJson(
                  {
                    reasoningEffort: 'none',
                    signal: this.abort.signal,
                    messages: [
                      {
                        role: 'system',
                        content: ARTICLE_RANKING_SYSTEM_PROMPT,
                      },
                      {
                        role: 'user',
                        content: [
                          `Topic: ${topic.text.replace(/\s+/g, ' ').trim()}`,
                          `Limit: ${limit}`,
                          '',
                          ...candidates.map(
                            ({ title }, index) =>
                              `${index + 1}. ${title.replace(/\s+/g, ' ').trim()}`,
                          ),
                        ].join('\n'),
                      },
                    ],
                  },
                  onCompletion,
                ),
            );
            selected = validateRanking(
              result,
              candidates.map(({ id }) => id),
              limit,
            );
          } catch {
            if (this.abort.signal.aborted) return false;
            outcome = 'failed';
          }
          if (outcome === 'success') {
            await tx.insert(topicArticleRankings).values(
              candidates.map(({ id }) => ({
                topicId: topic.id,
                articleId: id,
                selected: selected.has(id),
              })),
            );
          }
        }

        let interval = this.settings.RSS_ARTICLE_RANKING_INTERVAL_MS;
        if (outcome === 'failed') {
          interval = Math.min(interval, this.settings.RSS_RETRY_BASE_MS);
        } else if (newCount === 0) {
          interval = Math.min(interval, TOPIC_RANKING_WAIT_FOR_RSS_MS);
        }
        await tx
          .update(topics)
          .set({
            lastArticleRankingAt:
              outcome === 'success' && newCount > 0
                ? sql`clock_timestamp()`
                : undefined,
            nextArticleRankingAt: sql`clock_timestamp() + (${interval} * interval '1 millisecond')`,
          })
          .where(eq(topics.id, topic.id));
        return {
          topicId: topic.id,
          newCount,
          selectedCount: selected.size,
          reusedSummaryCount: candidates.filter(
            ({ id, hasSummary }) => hasSummary && selected.has(id),
          ).length,
          outcome,
        };
      })
      .then((result) => {
        if (!result) return false;
        this.logger.log({ event: 'topic_article_ranking', ...result });
        return true;
      });
  }

  async beforeApplicationShutdown() {
    this.abort.abort();
    await this.loop;
  }
}

export function validateRanking(
  result: unknown,
  candidateIds: string[],
  limit: number,
): Set<string> {
  const numbers =
    result && typeof result === 'object' && 'rankedArticleNumbers' in result
      ? result.rankedArticleNumbers
      : undefined;
  if (
    !Array.isArray(numbers) ||
    numbers.length > limit ||
    numbers.some(
      (number: unknown) =>
        typeof number !== 'number' ||
        !Number.isInteger(number) ||
        number < 1 ||
        number > candidateIds.length,
    ) ||
    new Set(numbers).size !== numbers.length
  ) {
    throw new Error('Invalid rankedArticleNumbers');
  }
  return new Set(numbers.map((number: number) => candidateIds[number - 1]));
}
