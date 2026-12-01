import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DatabaseModule } from '../database/database.module';
import { ArticleResolverModule } from '../article-resolver/article-resolver.module';
import { ArticleProcessingRepository } from './article-processing.repository';
import { ArticleProcessingService } from './article-processing.service';
import { ArticleEventSummarizer } from './article-event.summarizer';
import { ArticleEventMatcher } from './article-event.matcher';
import { ArticleSummaryEmbedder } from './article-summary.embedder';
import { EventSimilarityRepository } from './event-similarity.repository';
import { GoogleNewsLinksService } from '../article-resolver/google-news-links.service';
import { SourceRequestGate } from './source-request-gate';
import { GoogleNewsRssAdapter } from './google-news-rss.adapter';
import { RssWorkerRepository } from './rss-worker.repository';
import { RssWorkerService } from './rss-worker.service';
import { validateRssWorkerEnvironment } from './rss-worker.config';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateRssWorkerEnvironment,
    }),
    DatabaseModule,
    ArticleResolverModule,
  ],
  providers: [
    GoogleNewsLinksService,
    SourceRequestGate,
    GoogleNewsRssAdapter,
    RssWorkerRepository,
    RssWorkerService,
    ArticleProcessingRepository,
    ArticleEventSummarizer,
    ArticleEventMatcher,
    ArticleSummaryEmbedder,
    EventSimilarityRepository,
    ArticleProcessingService,
  ],
})
export class RssWorkerModule {}
