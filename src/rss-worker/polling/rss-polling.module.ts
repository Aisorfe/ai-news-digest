import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DatabaseModule } from '../../database/database.module';
import { GoogleNewsBatchResolver } from './google-news-batch-resolver';
import { GoogleNewsLinkCacheRepository } from './google-news-link-cache.repository';
import { GoogleNewsRssAdapter } from './google-news-rss.adapter';
import { RssWorkerRepository } from './rss-worker.repository';
import { RssWorkerService } from './rss-worker.service';
import { SourceRequestGate } from './source-request-gate';

@Module({
  imports: [ConfigModule, DatabaseModule],
  providers: [
    GoogleNewsBatchResolver,
    GoogleNewsLinkCacheRepository,
    GoogleNewsRssAdapter,
    RssWorkerRepository,
    RssWorkerService,
    SourceRequestGate,
  ],
  exports: [RssWorkerService],
})
export class RssPollingModule {}
