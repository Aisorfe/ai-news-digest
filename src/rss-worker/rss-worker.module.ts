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
import { GoogleNewsBatchResolver } from './google-news-batch-resolver';
import { SourceRequestGate } from './source-request-gate';
import { GoogleNewsRssAdapter } from './google-news-rss.adapter';
import { GoogleNewsLinkCacheRepository } from './google-news-link-cache.repository';
import { RssWorkerRepository } from './rss-worker.repository';
import { RssWorkerService } from './rss-worker.service';
import { TopicEventRepository } from './topic-event.repository';
import { TopicEventMatcher } from './topic-event-matcher';
import { TopicEventMatchingService } from './topic-event-matching.service';
import { RankingService } from './ranking.service';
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
    GoogleNewsBatchResolver,
    SourceRequestGate,
    GoogleNewsRssAdapter,
    GoogleNewsLinkCacheRepository,
    RssWorkerRepository,
    RssWorkerService,
    RankingService,
    ArticleProcessingRepository,
    ArticleEventSummarizer,
    ArticleEventMatcher,
    ArticleSummaryEmbedder,
    EventSimilarityRepository,
    ArticleProcessingService,
    TopicEventRepository,
    TopicEventMatcher,
    TopicEventMatchingService,
  ],
})
export class RssWorkerModule {}
