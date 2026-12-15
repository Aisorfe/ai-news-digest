import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DatabaseModule } from '../../database/database.module';
import { RankingService } from './ranking.service';

@Module({
  imports: [ConfigModule, DatabaseModule],
  providers: [RankingService],
  exports: [RankingService],
})
export class RankingModule {}
