import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ArticleResolverModule } from '../../article-resolver/article-resolver.module';
import { DatabaseModule } from '../../database/database.module';
import { ArticleEventMatcher } from './article-event.matcher';
import { ArticleEventSummarizer } from './article-event.summarizer';
import { ArticleProcessingRepository } from './article-processing.repository';
import { ArticleProcessingService } from './article-processing.service';
import { ArticleSummaryEmbedder } from './article-summary.embedder';
import { EventSimilarityRepository } from './event-similarity.repository';

@Module({
  imports: [ConfigModule, DatabaseModule, ArticleResolverModule],
  providers: [
    ArticleEventMatcher,
    ArticleEventSummarizer,
    ArticleProcessingRepository,
    ArticleProcessingService,
    ArticleSummaryEmbedder,
    EventSimilarityRepository,
  ],
  exports: [ArticleProcessingService],
})
export class ArticleProcessingModule {}
