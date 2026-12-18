import { BeforeApplicationShutdown, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { setTimeout as delay } from 'node:timers/promises';
import { ArticleProcessingRepository } from './article-processing.repository';
import { rssWorkerSettings } from '../rss-worker.config';

@Injectable()
export class ArticleCleanupService implements BeforeApplicationShutdown {
  private readonly logger = new Logger(ArticleCleanupService.name);
  private readonly settings;
  private readonly abort = new AbortController();
  private loop?: Promise<void>;

  constructor(
    config: ConfigService,
    private readonly repository: ArticleProcessingRepository,
  ) {
    this.settings = rssWorkerSettings(config);
  }

  run(): Promise<void> {
    this.loop ??= this.runLoop();
    return this.loop;
  }

  private async runLoop() {
    const { signal } = this.abort;
    while (!signal.aborted) {
      try {
        const expired = await this.repository.expireStalePending(
          this.settings.RSS_ARTICLE_MAX_AGE_HOURS,
        );
        if (expired > 0) {
          this.logger.log({
            event: 'article_stale_expired',
            articles: expired,
            maxAgeHours: this.settings.RSS_ARTICLE_MAX_AGE_HOURS,
          });
        }
      } catch (error) {
        this.logger.error({
          event: 'article_cleanup_failed',
          error: error instanceof Error ? error.message : String(error),
        });
      }
      if (!signal.aborted)
        await delay(this.settings.RSS_ARTICLE_CLEANUP_INTERVAL_MS, undefined, {
          signal,
        }).catch(() => undefined);
    }
  }

  async beforeApplicationShutdown() {
    this.abort.abort();
    await this.loop?.catch(() => undefined);
  }
}
