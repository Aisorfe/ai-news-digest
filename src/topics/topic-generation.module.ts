import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { DatabaseModule } from '../database/database.module';
import { DatabaseService } from '../database/database.service';
import { TopicGenerationService } from './topic-generation.service';
import { TopicsRepository } from './topics.repository';
import {
  TopicQueryGenerator,
  MockTopicQueryGenerator,
  UnconfiguredTopicQueryGenerator,
} from './topic-query.generator';
import { RouterAiTopicQueryGenerator } from './routerai-topic-query.generator';
import { validateTopicsConfig } from './topics.config';

@Module({
  imports: [DatabaseModule, ConfigModule],
  exports: [TopicGenerationService],
  providers: [
    TopicsRepository,
    TopicGenerationService,
    {
      provide: TopicQueryGenerator,
      inject: [ConfigService, DatabaseService],
      useFactory: (config: ConfigService, database: DatabaseService) => {
        const settings = validateTopicsConfig({
          TOPIC_GENERATOR_MODE: config.get('TOPIC_GENERATOR_MODE'),
          NODE_ENV: config.get('NODE_ENV'),
          ROUTERAI_API_KEY: config.get('ROUTERAI_API_KEY'),
          ROUTERAI_MODEL: config.get('ROUTERAI_MODEL'),
          ROUTERAI_TIMEOUT_MS: config.get('ROUTERAI_TIMEOUT_MS'),
        });
        if (settings.TOPIC_GENERATOR_MODE === 'routerai') {
          return new RouterAiTopicQueryGenerator(config, undefined, database);
        }
        return settings.TOPIC_GENERATOR_MODE === 'mock'
          ? new MockTopicQueryGenerator()
          : new UnconfiguredTopicQueryGenerator();
      },
    },
  ],
})
export class TopicGenerationModule {}
