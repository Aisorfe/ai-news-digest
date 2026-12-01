import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { setTimeout as delay } from 'node:timers/promises';
import { readArticleResolverConfig } from './article-resolver.config';
import { checkUrl } from './article-inspector';
import { createBrowserChecker } from './browser-checker';
import { checkWithFallback } from './check-with-fallback';
import { GoogleNewsLinksService } from './google-news-links.service';
import {
  buildGoogleNewsFeedUrl,
  googleNewsLocale,
  parseGoogleNewsFeed,
} from './rss-feed';
import { readHttpBody } from './http-body';
import type {
  FeedArticle,
  GoogleNewsLocale,
  ResolvedFeedArticle,
  RetrievedFeedArticle,
  ResolutionError,
} from './article-resolver.types';

export interface RetrievalOptions {
  browser?: boolean;
  minWords?: number;
}

@Injectable()
export class ArticleResolverService implements OnApplicationShutdown {
  private readonly settings;
  private readonly browser;

  constructor(
    config: ConfigService,
    private readonly links: GoogleNewsLinksService,
  ) {
    this.settings = readArticleResolverConfig(
      Object.fromEntries(
        [
          'ARTICLE_BROWSER_ENABLED',
          'ARTICLE_MIN_WORDS',
          'ARTICLE_HTTP_TIMEOUT_MS',
          'ARTICLE_BROWSER_TIMEOUT_MS',
          'ARTICLE_RENDER_TIMEOUT_MS',
          'GOOGLE_NEWS_TIMEOUT_MS',
          'GOOGLE_NEWS_DELAY_MS',
          'RSS_TIMEOUT_MS',
        ].map((key) => [key, config.get(key)]),
      ),
    );
    this.browser = createBrowserChecker({
      timeoutMs: this.settings.ARTICLE_BROWSER_TIMEOUT_MS,
      renderTimeoutMs: this.settings.ARTICLE_RENDER_TIMEOUT_MS,
    });
  }

  async fetchFeed(
    query: string,
    locale: GoogleNewsLocale = {},
  ): Promise<FeedArticle[]> {
    const response = await fetch(buildGoogleNewsFeedUrl(query, locale), {
      signal: AbortSignal.timeout(this.settings.RSS_TIMEOUT_MS),
      headers: {
        Accept: 'application/rss+xml,application/xml,text/xml',
        'User-Agent': 'AI-News-Digest/0.0.1',
      },
    });
    if (!response.ok) {
      await response.body?.cancel();
      const retryAfter = response.headers.get('retry-after');
      throw Object.assign(
        new Error(`Google News RSS returned HTTP ${response.status}`),
        { status: response.status, retryAfter },
      );
    }
    return parseGoogleNewsFeed(await readHttpBody(response));
  }

  async resolveLinks(
    articles: FeedArticle[],
    locale: GoogleNewsLocale = {},
  ): Promise<ResolvedFeedArticle[]> {
    if (!articles.length) return [];
    const results = await this.links.resolveMany(
      articles.map((article) => article.googleUrl),
      {
        ...googleNewsLocale(locale),
        concurrency: 1,
        delayMs: this.settings.GOOGLE_NEWS_DELAY_MS,
        timeoutMs: this.settings.GOOGLE_NEWS_TIMEOUT_MS,
      },
    );
    return results.map((result, index) => {
      if (result.error) {
        const error: Error & Partial<Omit<ResolutionError, 'cause'>> =
          result.error;
        let cause: unknown = error.cause;
        if (cause && typeof cause === 'object' && 'cause' in cause)
          cause = cause.cause;
        const metadata: ResolutionError = {
          code: typeof error.code === 'string' ? error.code : 'UNKNOWN_ERROR',
          message: error.message,
          status: error.status,
          retryAfter: error.retryAfter,
          cause:
            cause &&
            typeof cause === 'object' &&
            'code' in cause &&
            typeof cause.code === 'string'
              ? cause.code
              : undefined,
        };
        return { ...articles[index], error: metadata };
      }
      return { ...articles[index], url: result.url, method: result.method };
    });
  }

  fetchArticle(url: string, options: RetrievalOptions = {}) {
    const minWords = options.minWords ?? this.settings.ARTICLE_MIN_WORDS;
    if (!Number.isSafeInteger(minWords) || minWords < 1)
      throw new Error('minWords must be a positive integer');
    const browser = options.browser ?? this.settings.ARTICLE_BROWSER_ENABLED;
    return checkWithFallback(url, {
      minWords,
      httpCheck: (input, opts) =>
        checkUrl(input, {
          ...opts,
          timeoutMs: this.settings.ARTICLE_HTTP_TIMEOUT_MS,
        }),
      browserCheck: browser
        ? (input, opts) => this.browser.check(input, opts)
        : undefined,
    });
  }

  async resolveAndFetch(
    articles: FeedArticle[],
    locale: GoogleNewsLocale = {},
    options: RetrievalOptions = {},
  ): Promise<RetrievedFeedArticle[]> {
    const resolved = await this.resolveLinks(articles, locale);
    const output: RetrievedFeedArticle[] = [];
    for (const [index, article] of resolved.entries()) {
      const inspection = article.url
        ? await this.fetchArticle(article.url, options)
        : {
            classification: 'unresolved' as const,
            articleTextPresent: null,
            evidence: ['No resolved publisher URL'],
          };
      output.push({ ...article, inspection });
      if (index + 1 < resolved.length && this.settings.GOOGLE_NEWS_DELAY_MS > 0)
        await delay(this.settings.GOOGLE_NEWS_DELAY_MS);
    }
    return output;
  }

  async searchAndFetch(
    query: string,
    locale: GoogleNewsLocale = {},
    options: RetrievalOptions = {},
  ) {
    return this.resolveAndFetch(
      await this.fetchFeed(query, locale),
      locale,
      options,
    );
  }

  async closeBrowser() {
    await this.browser.close();
  }
  async onApplicationShutdown() {
    await this.closeBrowser();
  }
}
