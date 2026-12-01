import { BeforeApplicationShutdown, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { setTimeout as delay } from 'node:timers/promises';
import { ArticleResolverService } from '../article-resolver/article-resolver.service';
import type { ArticleRetrieval } from '../article-resolver/article-resolver.types';
import { ArticleEventExtractor } from './article-event.extractor';
import { ArticleProcessingRepository } from './article-processing.repository';
import type { ClaimedArticle } from './article-processing.types';
import { rssWorkerSettings } from './rss-worker.config';

const MAX_ERROR_LENGTH = 2000;

@Injectable()
export class ArticleProcessingService implements BeforeApplicationShutdown {
  private readonly logger = new Logger(ArticleProcessingService.name);
  private readonly settings;
  private readonly abort = new AbortController();
  private cycle?: Promise<void>;
  private loop?: Promise<void>;
  private lastIdleLogAt = 0;

  constructor(
    config: ConfigService,
    private readonly repository: ArticleProcessingRepository,
    private readonly resolver: ArticleResolverService,
    private readonly eventExtractor: ArticleEventExtractor,
  ) {
    this.settings = rssWorkerSettings(config);
  }

  run(): Promise<void> {
    this.loop ??= this.runLoop();
    return this.loop;
  }

  runOnce(): Promise<void> {
    this.cycle ??= this.processBatch().finally(() => {
      this.cycle = undefined;
    });
    return this.cycle;
  }

  private async runLoop() {
    this.logger.log({
      event: 'article_worker_started',
      concurrency: this.settings.ARTICLE_WORKER_CONCURRENCY,
      cycleMs: this.settings.ARTICLE_WORKER_CYCLE_MS,
      leaseMs: this.settings.ARTICLE_PROCESSING_LEASE_MS,
    });
    while (!this.abort.signal.aborted) {
      try {
        await this.runOnce();
      } catch (error) {
        this.logger.error({
          event: 'article_cycle_failed',
          error: errorMessage(error),
        });
      }
      if (!this.abort.signal.aborted) {
        await delay(this.settings.ARTICLE_WORKER_CYCLE_MS, undefined, {
          signal: this.abort.signal,
        }).catch(() => undefined);
      }
    }
  }

  private async processBatch() {
    if (this.abort.signal.aborted) return;
    const claimed = await this.repository.claim(
      this.settings.ARTICLE_WORKER_CONCURRENCY,
      this.settings.ARTICLE_PROCESSING_LEASE_MS,
    );
    if (!claimed.length) {
      if (Date.now() - this.lastIdleLogAt >= 60000) {
        this.logger.log({
          event: 'article_idle',
          nextCheckInMs: this.settings.ARTICLE_WORKER_CYCLE_MS,
        });
        this.lastIdleLogAt = Date.now();
      }
      return;
    }
    this.lastIdleLogAt = 0;
    this.logger.log({
      event: 'article_batch_started',
      articles: claimed.length,
    });
    await Promise.all(claimed.map((article) => this.process(article)));
  }

  private async process(article: ClaimedArticle) {
    this.logger.log({
      event: 'article_processing_started',
      articleId: article.id,
      url: article.canonicalUrl,
    });
    let extractedText: string | undefined;
    try {
      const result = await this.resolver.fetchArticle(article.canonicalUrl, {
        browser: false,
      });
      if (this.abort.signal.aborted) return;
      if (result.articleTextPresent === true && result.text?.trim()) {
        extractedText = result.text;
        const eventCandidates = await this.eventExtractor.extract({
          title: article.title,
          publishedAt: article.publishedAt,
          body: result.text,
        });
        this.logger.debug({
          event: 'article_event_candidates',
          articleId: article.id,
          title: article.title,
          count: eventCandidates.length,
          eventCandidates,
        });
        const saved = await this.repository.complete(article, {
          extractedText: result.text,
        });
        this.logOutcome(
          article,
          saved,
          'processed',
          result,
          eventCandidates.length,
        );
        return;
      }
      const status = result.articleTextPresent === false ? 'skipped' : 'failed';
      const saved = await this.repository.finishWithoutText(
        article,
        status,
        inspectionReason(result),
      );
      this.logOutcome(article, saved, status, result);
    } catch (error) {
      if (this.abort.signal.aborted) return;
      const saved = await this.repository.finishWithoutText(
        article,
        'failed',
        truncate(errorMessage(error)),
        extractedText,
      );
      this.logger.warn({
        event: 'article_processed',
        articleId: article.id,
        outcome: saved ? 'failed' : 'stale_result_discarded',
        error: errorMessage(error),
      });
    }
  }

  private logOutcome(
    article: ClaimedArticle,
    saved: boolean,
    outcome: 'processed' | 'failed' | 'skipped',
    result: ArticleRetrieval,
    eventCandidates?: number,
  ) {
    this.logger.log({
      event: 'article_processed',
      articleId: article.id,
      outcome: saved ? outcome : 'stale_result_discarded',
      classification: result.classification,
      retrievalMethod: result.retrievalMethod,
      wordCount: result.wordCount,
      eventCandidates,
    });
  }

  async beforeApplicationShutdown() {
    this.abort.abort();
    await this.loop?.catch(() => undefined);
    await this.cycle?.catch(() => undefined);
  }
}

function inspectionReason(result: ArticleRetrieval) {
  return truncate(
    [result.classification, ...result.evidence].filter(Boolean).join(': '),
  );
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Unknown article error';
}

function truncate(value: string) {
  return value.slice(0, MAX_ERROR_LENGTH);
}
