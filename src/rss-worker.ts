import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { RssWorkerModule } from './rss-worker/rss-worker.module';
import { RssWorkerService } from './rss-worker/rss-worker.service';
import { ArticleProcessingService } from './rss-worker/article-processing.service';

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(RssWorkerModule);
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
      app.get(RssWorkerService).run(),
      app.get(ArticleProcessingService).run(),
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
