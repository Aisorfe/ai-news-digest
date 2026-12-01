import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ArticleResolverService } from './article-resolver.service';
import { GoogleNewsLinksService } from './google-news-links.service';

@Module({
  imports: [ConfigModule],
  providers: [GoogleNewsLinksService, ArticleResolverService],
  exports: [ArticleResolverService],
})
export class ArticleResolverModule {}
