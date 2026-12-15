import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DatabaseModule } from '../../database/database.module';
import { TopicEventMatcher } from './topic-event-matcher';
import { TopicEventMatchingService } from './topic-event-matching.service';
import { TopicEventRepository } from './topic-event.repository';

@Module({
  imports: [ConfigModule, DatabaseModule],
  providers: [
    TopicEventMatcher,
    TopicEventMatchingService,
    TopicEventRepository,
  ],
  exports: [TopicEventMatchingService],
})
export class TopicEventMatchingModule {}
