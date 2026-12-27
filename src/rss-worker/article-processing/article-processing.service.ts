import { BeforeApplicationShutdown, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { setTimeout as delay } from 'node:timers/promises';
import { ArticleResolverService } from '../../article-resolver/article-resolver.service';
import type { ArticleRetrieval } from '../../article-resolver/article-resolver.types';
import { ArticleEventSummarizer } from './article-event.summarizer';
import { ArticleEventMatcher } from './article-event.matcher';
import { ArticleSummaryEmbedder } from './article-summary.embedder';
import { EventSimilarityRepository } from './event-similarity.repository';
import { ArticleProcessingRepository } from './article-processing.repository';
import type {
  ArticleSummaries,
  ClaimedArticle,
} from './article-processing.types';
import { rssWorkerSettings } from '../rss-worker.config';

const MAX_ERROR_LENGTH = 2000;

@Injectable()
export class ArticleProcessingService implements BeforeApplicationShutdown {
  private readonly logger = new Logger(ArticleProcessingService.name);
  private readonly settings;
  private readonly abort = new AbortController();
  private cycle?: Promise<boolean>;
  private loop?: Promise<void>;
  private eventClassificationTail = Promise.resolve();
  private lastIdleLogAt = 0;

  constructor(
    config: ConfigService,
    private readonly repository: ArticleProcessingRepository,
    private readonly resolver: ArticleResolverService,
    private readonly eventSummarizer: ArticleEventSummarizer,
    private readonly summaryEmbedder: ArticleSummaryEmbedder,
    private readonly eventSimilarity: EventSimilarityRepository,
    private readonly eventMatcher: ArticleEventMatcher,
  ) {
    this.settings = rssWorkerSettings(config);
  }

  run(): Promise<void> {
    this.loop ??= this.runLoop();
    return this.loop;
  }

  runOnce(): Promise<boolean> {
    return this.runCycle(false);
  }

  private runCycle(refill: boolean): Promise<boolean> {
    this.cycle ??= (refill ? this.processPool() : this.processBatch()).finally(
      () => {
        this.cycle = undefined;
      },
    );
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
        if (await this.runCycle(true)) continue;
      } catch (error) {
        this.logger.error({
          event: 'article_cycle_failed',
          error: errorMessage(error),
        });
      }
      if (!this.abort.signal.aborted) {
        await this.waitForWork();
      }
    }
  }

  private waitForWork() {
    return delay(this.settings.ARTICLE_WORKER_CYCLE_MS, undefined, {
      signal: this.abort.signal,
    }).catch(() => undefined);
  }

  private async processPool() {
    const active = new Set<Promise<void>>();
    try {
      while (!this.abort.signal.aborted) {
        const available =
          this.settings.ARTICLE_WORKER_CONCURRENCY - active.size;
        if (available === 0) {
          await Promise.race(active);
          continue;
        }

        const claimed = await this.claim(available, active.size === 0);
        if (!claimed.length) {
          if (!active.size) return false;
          await this.waitForWork();
          continue;
        }
        for (const article of claimed) {
          const task = this.process(article)
            .catch((error: unknown) => {
              this.logger.error({
                event: 'article_cycle_failed',
                articleId: article.id,
                error: errorMessage(error),
              });
              return this.waitForWork();
            })
            .finally(() => active.delete(task));
          active.add(task);
        }
      }
      return false;
    } finally {
      await Promise.all(active);
    }
  }

  private async processBatch() {
    if (this.abort.signal.aborted) return false;
    const claimed = await this.claim(this.settings.ARTICLE_WORKER_CONCURRENCY);
    await Promise.all(claimed.map((article) => this.process(article)));
    return claimed.length > 0;
  }

  private async claim(limit: number, reportIdle = true) {
    const claimed = await this.repository.claim(
      limit,
      this.settings.ARTICLE_PROCESSING_LEASE_MS,
      this.settings.RSS_ARTICLE_RANKING_ENABLED,
    );
    if (!claimed.length) {
      if (reportIdle && Date.now() - this.lastIdleLogAt >= 60000) {
        this.logger.log({
          event: 'article_idle',
          nextCheckInMs: this.settings.ARTICLE_WORKER_CYCLE_MS,
        });
        this.lastIdleLogAt = Date.now();
      }
      return claimed;
    }
    this.lastIdleLogAt = 0;
    this.logger.log({
      event: 'article_batch_started',
      articles: claimed.length,
    });
    return claimed;
  }

  private async process(article: ClaimedArticle) {
    this.logger.log({
      event: 'article_processing_started',
      articleId: article.id,
      url: article.canonicalUrl,
    });
    let extractedText: string | undefined;
    let summaries: ArticleSummaries | undefined;
    try {
      if (await this.skipExpired(article)) return;
      const result = await this.resolver.fetchArticle(article.canonicalUrl, {
        browser: false,
      });
      if (this.abort.signal.aborted) return;
      if (result.articleTextPresent === true && result.text?.trim()) {
        const publication = result.publication;
        if (publication) {
          // A date alone can prove staleness only once the entire day is outside the window.
          if (
            !publication.dayOnly ||
            publication.date.getTime() + 86400000 <= this.publicationCutoff()
          ) {
            article = { ...article, publishedAt: publication.date };
          }
        }
        if (await this.skipExpired(article)) return;
        extractedText = result.text;
        const { short, standard, occurredAt, newsType } =
          await this.eventSummarizer.summarize({
            title: article.title,
            publishedAt: article.publishedAt,
            body: result.text,
          });
        this.logger.debug({
          event: 'article_event_summary',
          articleId: article.id,
          title: article.title,
          summary: standard,
          summaryShort: short,
          occurredAt,
          newsType,
        });
        summaries = { summaryStandard: standard, summaryShort: short };
        if (newsType === 'retrospective') {
          const saved = await this.repository.finishWithoutText(
            article,
            'skipped',
            'retrospective_without_recent_development',
            extractedText,
            summaries,
          );
          this.logOutcome(article, saved, 'skipped', result);
          return;
        }
        const embedding = await this.summaryEmbedder.embed(standard);
        this.logger.debug({
          event: 'article_summary_embedding',
          articleId: article.id,
          model: this.summaryEmbedder.model,
          dimensions: embedding.length,
        });
        const releaseClassification = await this.acquireEventClassification();
        let completion;
        try {
          if (this.abort.signal.aborted) return;
          const matches = await this.eventSimilarity.findNearest(embedding, 5);
          this.logger.debug({
            event: 'article_event_matches',
            articleId: article.id,
            count: matches.length,
            matches,
          });
          const matchedEventId = matches.length
            ? await this.eventMatcher.match(standard, matches, occurredAt)
            : null;
          completion = await this.repository.complete(
            article,
            {
              extractedText: result.text,
              ...summaries,
              eventTitle: article.title,
              newsType,
              occurredAt,
              embedding,
            },
            matchedEventId,
          );
          this.logger.debug({
            event: 'article_event_classified',
            articleId: article.id,
            classification: !completion.saved
              ? 'stale_result_discarded'
              : completion.eventCreated
                ? 'new_event'
                : 'existing_event',
            eventId: completion.eventId,
            reason: !matches.length
              ? 'no_candidates'
              : this.eventMatcher.mode === 'local'
                ? 'local_result'
                : 'llm_result',
            saved: completion.saved,
          });
        } finally {
          releaseClassification();
        }
        this.logOutcome(article, completion.saved, 'processed', result);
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
        summaries,
      );
      this.logger.warn({
        event: 'article_processed',
        articleId: article.id,
        outcome: saved ? 'failed' : 'stale_result_discarded',
        error: errorMessage(error),
      });
    }
  }

  private publicationCutoff() {
    return Date.now() - this.settings.RSS_ARTICLE_MAX_AGE_HOURS * 3600000;
  }

  private async skipExpired(article: ClaimedArticle): Promise<boolean> {
    const cutoff = this.publicationCutoff();
    if (article.publishedAt && article.publishedAt.getTime() < cutoff) {
      const reason = 'publication_too_old';
      const saved = await this.repository.finishWithoutText(
        article,
        'skipped',
        reason,
      );
      this.logger.log({
        event: 'article_processed',
        articleId: article.id,
        outcome: saved ? 'skipped' : 'stale_result_discarded',
        reason,
        publishedAt: article.publishedAt.toISOString(),
        cutoff: new Date(cutoff).toISOString(),
      });
      return true;
    }
    return false;
  }

  private logOutcome(
    article: ClaimedArticle,
    saved: boolean,
    outcome: 'processed' | 'failed' | 'skipped',
    result: ArticleRetrieval,
  ) {
    this.logger.log({
      event: 'article_processed',
      articleId: article.id,
      outcome: saved ? outcome : 'stale_result_discarded',
      classification: result.classification,
      retrievalMethod: result.retrievalMethod,
      wordCount: result.wordCount,
    });
  }

  async beforeApplicationShutdown() {
    this.abort.abort();
    await this.loop?.catch(() => undefined);
    await this.cycle?.catch(() => undefined);
  }

  private async acquireEventClassification(): Promise<() => void> {
    const previous = this.eventClassificationTail;
    let release!: () => void;
    this.eventClassificationTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    return release;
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
