import {
  BeforeApplicationShutdown,
  Injectable,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  and,
  eq,
  exists,
  gte,
  isNotNull,
  isNull,
  lte,
  notExists,
  or,
  sql,
} from 'drizzle-orm';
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
import { LocalRankingClient } from './local-ranking.client';
import { ARTICLE_RANKING_PROMPT } from './ranking.prompt';
import { rssWorkerSettings } from '../rss-worker.config';

@Injectable()
export class RankingService implements OnModuleInit, BeforeApplicationShutdown {
  private readonly logger = new Logger(RankingService.name);
  private readonly settings;
  private readonly client;
  private readonly local?: LocalRankingClient;
  private readonly abort = new AbortController();
  private loop?: Promise<void>;

  constructor(
    config: ConfigService,
    private readonly database: DatabaseService,
  ) {
    this.settings = rssWorkerSettings(config);
    this.client = new RouterAiLlmClient(config);
    if (
      this.settings.RSS_ARTICLE_RANKING_ENABLED &&
      this.settings.RSS_ARTICLE_RANKING_MODE === 'local'
    )
      this.local = new LocalRankingClient(config);
  }

  async onModuleInit() {
    await this.local?.start();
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
        const candidatesFor = (topicId: string | typeof topics.id) =>
          tx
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
                eq(topicSearchQueries.topicId, topicId),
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
                        eq(topicArticleRankings.topicId, topicId),
                        eq(topicArticleRankings.articleId, articles.id),
                        isNotNull(topicArticleRankings.score),
                      ),
                    ),
                ),
              ),
            )
            .orderBy(articles.id);

        const [topic] = await tx
          .select({
            id: topics.id,
            text: topics.topicText,
            matchCriteria: topics.matchCriteria,
            minArticleScore: topics.minArticleScore,
            criteriaVersion: topics.criteriaVersion,
          })
          .from(topics)
          .where(
            and(
              eq(topics.generationStatus, 'ready'),
              or(
                isNull(topics.rankingRetryAt),
                lte(topics.rankingRetryAt, sql`now()`),
              ),
              exists(candidatesFor(topics.id)),
              exists(
                tx
                  .select({ one: sql`1` })
                  .from(userTopics)
                  .where(eq(userTopics.topicId, topics.id)),
              ),
            ),
          )
          .orderBy(
            sql`coalesce(${topics.rankingRetryAt}, ${topics.lastArticleRankingAt}, ${topics.createdAt})`,
            topics.id,
          )
          .limit(1)
          .for('no key update', { skipLocked: true });
        if (!topic) return false;

        const candidates = await candidatesFor(topic.id);

        const newCount = candidates.length;
        let scores: number[] = [];
        let outcome = 'success';
        let source: NonNullable<
          typeof topicArticleRankings.$inferInsert.source
        > = this.local ? 'local' : 'llm';
        if (newCount) {
          try {
            const localScores = await this.local?.rank(
              topic.id,
              topic.criteriaVersion,
              candidates.map(({ title }) => title),
            );
            if (this.abort.signal.aborted) return false;
            if (localScores) {
              scores = localScores;
            } else {
              source = this.local ? 'llm_fallback' : 'llm';
              scores = await this.rankWithLlm(tx, topic, candidates);
            }
          } catch (error) {
            if (this.abort.signal.aborted) return false;
            if (source === 'local')
              this.logger.warn({
                event: 'local_ranking_failed',
                error: error instanceof Error ? error.message : 'Unknown error',
              });
            outcome = 'failed';
          }
          if (outcome === 'success') {
            await tx
              .insert(topicArticleRankings)
              .values(
                candidates.map(({ id }, index) => ({
                  topicId: topic.id,
                  articleId: id,
                  score: scores[index],
                  source,
                  criteriaVersion: topic.criteriaVersion,
                  scoredAt: sql`statement_timestamp()`,
                  selected: scores[index] >= topic.minArticleScore,
                })),
              )
              .onConflictDoUpdate({
                target: [
                  topicArticleRankings.topicId,
                  topicArticleRankings.articleId,
                ],
                set: {
                  score: sql`excluded.score`,
                  source: sql`excluded.source`,
                  criteriaVersion: sql`excluded.criteria_version`,
                  scoredAt: sql`excluded.scored_at`,
                  selected: sql`excluded.selected`,
                },
              });
          }
        }

        const retryDelay = Math.min(
          this.settings.RSS_ARTICLE_RANKING_INTERVAL_MS,
          this.settings.RSS_RETRY_BASE_MS,
        );
        await tx
          .update(topics)
          .set({
            lastArticleRankingAt:
              outcome === 'success' && newCount > 0
                ? sql`statement_timestamp()`
                : undefined,
            rankingRetryAt:
              outcome === 'failed'
                ? sql`statement_timestamp() + (${retryDelay} * interval '1 millisecond')`
                : null,
          })
          .where(eq(topics.id, topic.id));
        return {
          topicId: topic.id,
          newCount,
          selectedCount: scores.filter(
            (score) => score >= topic.minArticleScore,
          ).length,
          reusedSummaryCount: candidates.filter(
            ({ hasSummary }, index) =>
              hasSummary && scores[index] >= topic.minArticleScore,
          ).length,
          outcome,
          source,
        };
      })
      .then((result) => {
        if (!result) return false;
        this.logger.log({ event: 'topic_article_ranking', ...result });
        return true;
      });
  }

  private rankWithLlm(
    tx: Parameters<Parameters<DatabaseService['db']['transaction']>[0]>[0],
    topic: { text: string; matchCriteria: Record<string, unknown> },
    candidates: readonly { title: string }[],
  ) {
    const headlines = candidates.map(({ title }, index) => ({
      id: `a${index + 1}`,
      title,
    }));
    const promptFields = {
      topic: topic.text,
      match_criteria_json: JSON.stringify(topic.matchCriteria),
      headlines_json: JSON.stringify(headlines),
    };
    const prompt = ARTICLE_RANKING_PROMPT.replace(
      /\{\{(topic|match_criteria_json|headlines_json)\}\}/g,
      (_, field: keyof typeof promptFields) => promptFields[field],
    );
    return trackLlmCall(this.logger, tx, 'ranking', async (onCompletion) => {
      const completion = await this.client.complete({
        signal: this.abort.signal,
        reasoningEffort: 'none',
        messages: [{ role: 'user', content: prompt }],
      });
      onCompletion(completion);
      return validateRanking(
        JSON.parse(completion.content),
        headlines.map(({ id }) => id),
      );
    });
  }

  async beforeApplicationShutdown() {
    this.abort.abort();
    this.local?.stop();
    await this.loop;
  }
}

export function validateRanking(
  result: unknown,
  candidateIds: string[],
): number[] {
  if (!Array.isArray(result) || result.length !== candidateIds.length) {
    throw new Error('Expected one ranking score per headline');
  }
  return candidateIds.map((id, index) => {
    const entry: unknown = result[index];
    if (
      !entry ||
      typeof entry !== 'object' ||
      Object.keys(entry).length !== 2 ||
      !('id' in entry) ||
      entry.id !== id ||
      !('score' in entry) ||
      typeof entry.score !== 'number' ||
      !Number.isInteger(entry.score) ||
      entry.score < 0 ||
      entry.score > 10
    ) {
      throw new Error('Invalid headline ranking score');
    }
    return entry.score;
  });
}
