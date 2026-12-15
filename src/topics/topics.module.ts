import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { AuthModule } from '../auth/auth.module';
import { DatabaseService } from '../database/database.service';
import { DatabaseModule } from '../database/database.module';
import {
  TopicQueryGenerator,
  MockTopicQueryGenerator,
  UnconfiguredTopicQueryGenerator,
} from './topic-query.generator';
import { TopicsController } from './topics.controller';
import { TopicsRepository } from './topics.repository';
import { TopicsService } from './topics.service';
import { validateTopicsConfig } from './topics.config';
import { RouterAiTopicQueryGenerator } from './routerai-topic-query.generator';

@Module({
  imports: [AuthModule, DatabaseModule, ConfigModule],
  controllers: [TopicsController],
  providers: [
    TopicsRepository,
    TopicsService,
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
export class TopicsModule {}
