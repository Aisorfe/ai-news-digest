import { BeforeApplicationShutdown, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { rssWorkerSettings } from '../rss-worker.config';
import { setTimeout as delay } from 'node:timers/promises';
import { LlmClientError } from '../../llm/llm.errors';
import { TopicEventRepository } from './topic-event.repository';
import { TopicEventMatcher } from './topic-event-matcher';

const pageSize = 20;
const cycleMs = 5000;

@Injectable()
export class TopicEventMatchingService implements BeforeApplicationShutdown {
  private readonly logger = new Logger(TopicEventMatchingService.name);
  private readonly rankingEnabled;
  private readonly abort = new AbortController();
  private loop?: Promise<void>;
  private after?: { eventId: string; topicId: string };

  constructor(
    private readonly repository: TopicEventRepository,
    private readonly matcher: TopicEventMatcher,
    config: ConfigService,
  ) {
    this.rankingEnabled = rssWorkerSettings(config).RSS_ARTICLE_RANKING_ENABLED;
  }

  run(): Promise<void> {
    this.loop ??= this.runLoop();
    return this.loop;
  }

  private async runLoop() {
    const { signal } = this.abort;
    while (!signal.aborted) {
      try {
        await this.processPage(signal);
      } catch (error) {
        this.logger.error({
          event: 'topic_event_cycle_failed',
          error: error instanceof Error ? error.message : String(error),
        });
      }
      if (!signal.aborted)
        await delay(cycleMs, undefined, { signal }).catch(() => undefined);
    }
  }

  private async processPage(signal: AbortSignal): Promise<void> {
    const candidates = await this.repository.findPending(
      pageSize,
      this.after,
      this.rankingEnabled,
    );
    for (const candidate of candidates) {
      if (signal.aborted) return;
      const { topicId, criteriaVersion, eventId, eventVersion } = candidate;
      const key = { topicId, criteriaVersion, eventId, eventVersion };
      this.after = { eventId, topicId };
      const startedAt = Date.now();
      try {
        const { isMatch, usage } = await this.matcher.match(
          candidate.summaryStandard,
          candidate.matchCriteria,
          signal,
        );
        if (signal.aborted) return;
        const saved = await this.repository.save(key, isMatch);
        this.logger.log({
          event: 'topic_event_evaluated',
          ...key,
          isMatch,
          saved,
          usage,
          durationMs: Date.now() - startedAt,
        });
      } catch (error) {
        if (signal.aborted) return;
        this.logger.warn({
          event: 'topic_event_evaluation_failed',
          ...key,
          error: error instanceof Error ? error.message : String(error),
          status: error instanceof LlmClientError ? error.status : undefined,
        });
        if (error instanceof LlmClientError && error.status === 429) return;
      }
    }
    if (candidates.length < pageSize) this.after = undefined;
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.abort.abort();
    await this.loop;
  }
}
