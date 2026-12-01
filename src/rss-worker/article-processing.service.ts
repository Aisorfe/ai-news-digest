import { BeforeApplicationShutdown, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { setTimeout as delay } from 'node:timers/promises';
import { ArticleResolverService } from '../article-resolver/article-resolver.service';
import type { ArticleRetrieval } from '../article-resolver/article-resolver.types';
import { ArticleEventSummarizer } from './article-event.summarizer';
import { ArticleEventMatcher } from './article-event.matcher';
import { ArticleSummaryEmbedder } from './article-summary.embedder';
import { EventSimilarityRepository } from './event-similarity.repository';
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
    let llmSummary: string | undefined;
    try {
      const result = await this.resolver.fetchArticle(article.canonicalUrl, {
        browser: false,
      });
      if (this.abort.signal.aborted) return;
      if (result.articleTextPresent === true && result.text?.trim()) {
        extractedText = result.text;
        const eventSummary = await this.eventSummarizer.summarize({
          title: article.title,
          publishedAt: article.publishedAt,
          body: result.text,
        });
        this.logger.debug({
          event: 'article_event_summary',
          articleId: article.id,
          title: article.title,
          summary: eventSummary,
        });
        llmSummary = eventSummary;
        const embedding = await this.summaryEmbedder.embed(eventSummary);
        this.logger.debug({
          event: 'article_summary_embedding',
          articleId: article.id,
          model: this.summaryEmbedder.model,
          dimensions: embedding.length,
          embedding,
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
            ? await this.eventMatcher.match(eventSummary, matches)
            : null;
          completion = await this.repository.complete(
            article,
            {
              extractedText: result.text,
              llmSummary: eventSummary,
              eventTitle: article.title,
              eventSummaryShort: firstSentence(eventSummary),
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
            reason: matches.length ? 'llm_result' : 'no_candidates',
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
        llmSummary,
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

function firstSentence(value: string) {
  const [sentence] = Array.from(
    new Intl.Segmenter('en', { granularity: 'sentence' }).segment(value),
    ({ segment }) => segment.trim(),
  );
  return sentence || value.trim();
}
