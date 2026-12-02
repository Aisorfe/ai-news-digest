import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { EventsController } from './events.controller';
import { EventsRepository } from './events.repository';

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [EventsController],
  providers: [EventsRepository],
})
export class EventsModule {}
