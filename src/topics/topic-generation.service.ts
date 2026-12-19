import { BeforeApplicationShutdown, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, exists, inArray, lte, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseService } from '../database/database.service';
import { topics, userTopics } from '../database/schema';
import { TopicQueryGenerator } from './topic-query.generator';
import { TopicsRepository } from './topics.repository';
import { validateTopicPlan } from './topic-plan';
import { validateTopicsConfig } from './topics.config';

@Injectable()
export class TopicGenerationService implements BeforeApplicationShutdown {
  private readonly logger = new Logger(TopicGenerationService.name);
  private readonly settings;
  private readonly abort = new AbortController();
  private loop?: Promise<void>;

  constructor(
    private readonly database: DatabaseService,
    private readonly repository: TopicsRepository,
    private readonly generator: TopicQueryGenerator,
    config: ConfigService,
  ) {
    this.settings = validateTopicsConfig(
      Object.fromEntries(
        [
          'NODE_ENV',
          'TOPIC_GENERATOR_MODE',
          'SEARCH_SOURCE',
          'SEARCH_SOURCE_PARAMS',
          'ROUTERAI_API_KEY',
          'ROUTERAI_MODEL',
          'ROUTERAI_TIMEOUT_MS',
        ].map((key) => [key, config.get(key)]),
      ),
    );
  }

  run() {
    if (this.settings.TOPIC_GENERATOR_MODE === 'disabled')
      return Promise.resolve();
    return (this.loop ??= this.runLoop());
  }

  async beforeApplicationShutdown() {
    this.abort.abort();
    await this.loop;
  }

  private async runLoop() {
    while (!this.abort.signal.aborted) {
      try {
        if (await this.generateNext()) continue;
      } catch (error) {
        this.logger.error('Topic generation queue failed', error);
      }
      await delay(1000, undefined, { signal: this.abort.signal }).catch(
        () => undefined,
      );
    }
  }

  async generateNext() {
    const token = randomUUID();
    const db = this.database.db;
    const job = await db.transaction(async (tx) => {
      const [candidate] = await tx
        .select({
          id: topics.id,
          text: topics.topicText,
          attempts: topics.generationAttempts,
        })
        .from(topics)
        .where(
          and(
            inArray(topics.generationStatus, ['pending', 'processing']),
            lte(topics.generationAvailableAt, sql`now()`),
            exists(
              tx
                .select({ one: sql`1` })
                .from(userTopics)
                .where(eq(userTopics.topicId, topics.id)),
            ),
          ),
        )
        .orderBy(topics.generationAvailableAt, topics.id)
        .limit(1)
        .for('no key update', { skipLocked: true });
      if (!candidate) return undefined;
      if (candidate.attempts >= 3) {
        await tx
          .update(topics)
          .set({ generationStatus: 'failed', generationToken: null })
          .where(eq(topics.id, candidate.id));
        return null;
      }
      await tx
        .update(topics)
        .set({
          generationStatus: 'processing',
          generationAttempts: candidate.attempts + 1,
          generationToken: token,
          generationAvailableAt: sql`now() + interval '6 minutes'`,
        })
        .where(eq(topics.id, candidate.id));
      return candidate;
    });
    if (job === undefined) return false;
    if (job === null) return true;
    try {
      const plan = validateTopicPlan(
        await this.generator.generate(job.text, this.abort.signal),
      );
      await this.repository.completeGeneration(
        job.id,
        token,
        plan,
        this.settings.SEARCH_SOURCE,
        this.settings.SEARCH_SOURCE_PARAMS,
      );
    } catch (error) {
      if (this.abort.signal.aborted) {
        await db
          .update(topics)
          .set({
            generationStatus: 'pending',
            generationAttempts: job.attempts,
            generationToken: null,
            generationAvailableAt: sql`now()`,
          })
          .where(and(eq(topics.id, job.id), eq(topics.generationToken, token)));
        return true;
      }
      this.logger.warn({
        event: 'topic_generation_failed',
        topicId: job.id,
        attempt: job.attempts + 1,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
      await db
        .update(topics)
        .set({
          generationStatus: job.attempts + 1 >= 3 ? 'failed' : 'pending',
          generationToken: null,
          generationAvailableAt: sql`now() + (${30 * 2 ** job.attempts} * interval '1 second')`,
        })
        .where(and(eq(topics.id, job.id), eq(topics.generationToken, token)));
    }
    return true;
  }
}
