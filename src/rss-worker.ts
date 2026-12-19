import 'reflect-metadata';
import { TopicGenerationService } from './topics/topic-generation.service';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { RssWorkerModule } from './rss-worker/rss-worker.module';
import { RssWorkerService } from './rss-worker/polling/rss-worker.service';
import { ArticleProcessingService } from './rss-worker/article-processing/article-processing.service';
import { ArticleCleanupService } from './rss-worker/article-processing/article-cleanup.service';
import { TopicEventMatchingService } from './rss-worker/topic-event-matching/topic-event-matching.service';
import { RankingService } from './rss-worker/ranking/ranking.service';
import { RssWorkerLogger } from './rss-worker/rss-worker.logger';

async function bootstrap() {
  const logger = new RssWorkerLogger();
  Logger.overrideLogger(logger);
  const app = await NestFactory.createApplicationContext(RssWorkerModule, {
    logger,
  });
  let closing: Promise<void> | undefined;
  const close = () => (closing ??= app.close());
  const shutdown = () => {
    void close().catch((error) => {
      Logger.error(error, undefined, 'RssWorker');
      process.exitCode = 1;
    });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  try {
    await Promise.all([
      app.get(TopicGenerationService).run(),
      app.get(RssWorkerService).run(),
      app.get(RankingService).run(),
      app.get(ArticleProcessingService).run(),
      app.get(ArticleCleanupService).run(),
      app.get(TopicEventMatchingService).run(),
    ]);
  } finally {
    await close();
    process.off('SIGINT', shutdown);
    process.off('SIGTERM', shutdown);
  }
}

bootstrap().catch((error: unknown) => {
  Logger.error(error, undefined, 'RssWorker');
  process.exitCode = 1;
});
