import { Injectable } from '@nestjs/common';
import type { ResolveManyOptions } from '@webcrawlerapi/google-news-url-resolver' with {
  'resolution-mode': 'import',
};

@Injectable()
export class GoogleNewsLinksService {
  async resolveMany(urls: string[], options: ResolveManyOptions) {
    const resolver = await import('@webcrawlerapi/google-news-url-resolver');
    return resolver.resolveMany(urls, options);
  }
}
