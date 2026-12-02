import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { EventsController } from './events.controller';
import { EventsRepository } from './events.repository';
import { FeedController } from './feed.controller';

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [EventsController, FeedController],
  providers: [EventsRepository],
})
export class EventsModule {}
