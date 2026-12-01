import { BeforeApplicationShutdown, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { setTimeout as delay } from 'node:timers/promises';
import { GoogleNewsRssAdapter, RssPollError } from './google-news-rss.adapter';
import { SourceRateLimitError, SourceRequestGate } from './source-request-gate';
import { RssWorkerRepository } from './rss-worker.repository';
import { rssWorkerSettings } from './rss-worker.config';
import type { RssPollResult } from './rss-worker.types';

@Injectable()
export class RssWorkerService implements BeforeApplicationShutdown {
  private readonly logger = new Logger(RssWorkerService.name);
  private readonly settings;
  private readonly abort = new AbortController();
  private cycle?: Promise<void>;
  private loop?: Promise<void>;
  private lastIdleLogAt = 0;

  constructor(
    config: ConfigService,
    private readonly repository: RssWorkerRepository,
    private readonly adapter: GoogleNewsRssAdapter,
    private readonly gate: SourceRequestGate,
  ) {
    this.settings = rssWorkerSettings(config);
  }

  run(): Promise<void> {
    this.loop ??= this.runLoop();
    return this.loop;
  }

  runOnce(): Promise<void> {
    this.cycle ??= this.pollBatch().finally(() => {
      this.cycle = undefined;
    });
    return this.cycle;
  }

  private async runLoop() {
    this.logger.log({
      event: 'rss_worker_started',
      source: this.adapter.source,
      batchSize: this.settings.RSS_WORKER_BATCH_SIZE,
      cycleMs: this.settings.RSS_WORKER_CYCLE_MS,
      coreIntervalMs: this.settings.RSS_CORE_INTERVAL_MS,
      supplementalIntervalMs: this.settings.RSS_SUPPLEMENTAL_INTERVAL_MS,
    });
    while (!this.abort.signal.aborted) {
      try {
        await this.runOnce();
      } catch {
        this.logger.error('RSS cycle failed; retrying on the next cycle');
      }
      if (!this.abort.signal.aborted) {
        await delay(this.settings.RSS_WORKER_CYCLE_MS, undefined, {
          signal: this.abort.signal,
        }).catch(() => undefined);
      }
    }
  }

  private async pollBatch() {
    if (this.abort.signal.aborted) return;
    const reportIdle = Date.now() - this.lastIdleLogAt >= 60000;
    if (reportIdle) {
      this.logger.log({
        event: 'rss_cycle_check',
        source: this.adapter.source,
      });
    }
    const sources = this.gate.isPaused(this.adapter.source)
      ? []
      : [this.adapter.source];
    const queries = await this.repository.findDue(
      this.settings.RSS_WORKER_BATCH_SIZE,
      sources,
    );
    if (!queries.length) {
      if (reportIdle) {
        this.logger.log({
          event: 'rss_idle',
          source: this.adapter.source,
          reason: sources.length ? 'no_due_queries' : 'source_paused',
          sourcePausedUntil: sources.length
            ? undefined
            : new Date(
                this.gate.pausedUntil(this.adapter.source),
              ).toISOString(),
          nextCheckInMs: this.settings.RSS_WORKER_CYCLE_MS,
        });
        this.lastIdleLogAt = Date.now();
      }
      return;
    }
    this.lastIdleLogAt = 0;
    this.logger.log({
      event: 'rss_batch_started',
      source: this.adapter.source,
      queries: queries.length,
    });
    for (const query of queries) {
      if (this.abort.signal.aborted) break;
      if (this.gate.isPaused(query.source)) continue;
      let poll: RssPollResult | undefined;
      try {
        this.logger.log({
          event: 'rss_poll_started',
          source: query.source,
          queryId: query.id,
          queryText: query.queryText,
          priority: query.isCore ? 'core' : 'supplemental',
        });
        poll = await this.adapter.poll(query);
        if (this.abort.signal.aborted) break;
        const interval = query.isCore
          ? this.settings.RSS_CORE_INTERVAL_MS
          : this.settings.RSS_SUPPLEMENTAL_INTERVAL_MS;
        this.logger.log({
          event: 'rss_poll_saving',
          queryId: query.id,
          articles: poll.articles.length,
          unresolved: poll.unresolved,
          filteredByDate: poll.filteredByDate,
        });
        const saved = await this.repository.saveSuccess(query, poll, interval);
        this.logger.log({
          event: 'rss_poll',
          source: query.source,
          queryId: query.id,
          outcome: 'success',
          returned: poll.returned,
          created: saved.created,
          linked: saved.linked,
          unresolved: poll.unresolved,
          filteredByDate: poll.filteredByDate,
        });
      } catch (error) {
        if (this.abort.signal.aborted) break;
        const backoff = Math.min(
          this.settings.RSS_RETRY_MAX_MS,
          this.settings.RSS_RETRY_BASE_MS *
            2 ** Math.min(query.consecutiveFailures, 30),
        );
        let retryAt = Date.now() + backoff;
        let pauseUntil: Date | undefined;
        let status: number | null =
          poll?.httpStatus ??
          (error instanceof RssPollError ? (error.status ?? null) : null);
        if (error instanceof SourceRateLimitError) {
          status = 429;
          retryAt = Math.max(retryAt, error.pausedUntil);
          this.gate.pause(query.source, retryAt);
          pauseUntil = new Date(retryAt);
        }
        await this.repository.saveFailure(
          query,
          status,
          new Date(retryAt),
          pauseUntil,
        );
        this.logger.warn({
          event: 'rss_poll',
          source: query.source,
          queryId: query.id,
          outcome: 'failure',
          status,
          returned:
            poll?.returned ??
            (error instanceof RssPollError ||
            error instanceof SourceRateLimitError
              ? error.returned
              : 0),
          created: 0,
          unresolved:
            poll?.unresolved ??
            (error instanceof RssPollError ||
            error instanceof SourceRateLimitError
              ? error.unresolved
              : 0),
          failures: query.consecutiveFailures + 1,
          nextPollAt: new Date(retryAt).toISOString(),
          sourcePausedUntil: pauseUntil?.toISOString(),
        });
      }
    }
  }

  async beforeApplicationShutdown() {
    this.abort.abort();
    this.gate.stop();
    await this.loop?.catch(() => undefined);
    await this.cycle?.catch(() => undefined);
  }
}
