import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ArticleProcessingModule } from './article-processing/article-processing.module';
import { RssPollingModule } from './polling/rss-polling.module';
import { RankingModule } from './ranking/ranking.module';
import { validateRssWorkerEnvironment } from './rss-worker.config';
import { TopicEventMatchingModule } from './topic-event-matching/topic-event-matching.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateRssWorkerEnvironment,
    }),
    RssPollingModule,
    RankingModule,
    ArticleProcessingModule,
    TopicEventMatchingModule,
  ],
})
export class RssWorkerModule {}
