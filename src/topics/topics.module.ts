import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { TopicsController } from './topics.controller';
import { TopicsRepository } from './topics.repository';
import { TopicsService } from './topics.service';

@Module({
  imports: [AuthModule, DatabaseModule, ConfigModule],
  controllers: [TopicsController],
  providers: [TopicsRepository, TopicsService],
})
export class TopicsModule {}
