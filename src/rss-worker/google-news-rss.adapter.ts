import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GoogleNewsLinksService } from '../article-resolver/google-news-links.service';
import {
  buildGoogleNewsFeedUrl,
  googleNewsLocale,
  parseGoogleNewsFeed,
} from '../article-resolver/rss-feed';
import { readHttpBody } from '../article-resolver/http-body';
import { httpUrl } from '../article-resolver/article-resolver.types';
import { canonicalPublisherUrl } from './canonical-url';
import { rssWorkerSettings } from './rss-worker.config';
import { SourceRateLimitError, SourceRequestGate } from './source-request-gate';
import type { DueSearchQuery, RssPollResult } from './rss-worker.types';

export class RssPollError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly returned = 0,
    readonly unresolved = 0,
  ) {
    super(message);
  }
}

@Injectable()
export class GoogleNewsRssAdapter {
  private readonly logger = new Logger(GoogleNewsRssAdapter.name);
  readonly source: string;
  private readonly settings;
  constructor(
    config: ConfigService,
    private readonly gate: SourceRequestGate,
    private readonly links: GoogleNewsLinksService,
  ) {
    this.settings = rssWorkerSettings(config);
    this.source = this.settings.SEARCH_SOURCE;
  }

  private isSource(url: URL): boolean {
    return (
      url.origin === 'https://news.google.com' ||
      url.origin === new URL(this.settings.GOOGLE_NEWS_RSS_URL).origin
    );
  }

  private async sourceFetch(
    input: string,
    init: RequestInit,
    resolution: boolean,
  ): Promise<Response> {
    let url = new URL(httpUrl(input));
    let request = { ...init };
    for (let hop = 0; hop <= 5; hop++) {
      if (!this.isSource(url))
        throw new RssPollError('Unexpected RSS source redirect');
      const response = await this.gate.request(
        this.source,
        url.href,
        request,
        resolution
          ? this.settings.GOOGLE_NEWS_TIMEOUT_MS
          : this.settings.RSS_TIMEOUT_MS,
      );
      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location)
        throw new RssPollError(
          'Source redirect has no Location',
          response.status,
        );
      const next = new URL(httpUrl(new URL(location, url).href));
      if (!this.isSource(next)) {
        if (!resolution)
          throw new RssPollError(
            'RSS feed redirected outside the source',
            response.status,
          );
        const publisher = canonicalPublisherUrl(next.href);
        // Ресолверу нужен только адрес redirect: к издателю не делаем GET и не скачиваем HTML.
        const redirect = new Response('', { status: 200 });
        Object.defineProperty(redirect, 'url', { value: publisher });
        return redirect;
      }
      if (
        response.status === 303 ||
        ([301, 302].includes(response.status) &&
          request.method?.toUpperCase() === 'POST')
      ) {
        request = { ...request, method: 'GET', body: undefined };
      }
      url = next;
    }
    throw new RssPollError('Too many RSS source redirects');
  }

  async poll(query: DueSearchQuery): Promise<RssPollResult> {
    const locale = googleNewsLocale(query.sourceParams);
    const standard = new URL(buildGoogleNewsFeedUrl(query.queryText, locale));
    const feedUrl = new URL(this.settings.GOOGLE_NEWS_RSS_URL);
    standard.searchParams.forEach((value, key) =>
      feedUrl.searchParams.set(key, value),
    );
    const response = await this.sourceFetch(
      feedUrl.href,
      {
        headers: {
          Accept: 'application/rss+xml,application/xml,text/xml',
          'User-Agent': 'AI-News-Digest/0.0.1',
        },
      },
      false,
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw new RssPollError(
        `RSS returned HTTP ${response.status}`,
        response.status,
      );
    }
    let items;
    try {
      items = parseGoogleNewsFeed(await readHttpBody(response), {
        allowMissingLinks: true,
      });
    } catch {
      throw new RssPollError(
        'Invalid or unreadable RSS response',
        response.status,
      );
    }
    const cutoff =
      Date.now() - this.settings.RSS_ARTICLE_MAX_AGE_HOURS * 60 * 60 * 1000;
    const missingPubDate = items.filter((item) => !item.publishedAt).length;
    const stalePubDate = items.filter(
      (item) => item.publishedAt && item.publishedAt.getTime() < cutoff,
    ).length;
    const eligibleItems = items.filter(
      (item) => item.publishedAt && item.publishedAt.getTime() >= cutoff,
    );
    const filteredByDate = missingPubDate + stalePubDate;
    const articles = new Map<string, RssPollResult['articles'][number]>();
    this.logger.log({
      event: 'rss_feed_received',
      queryId: query.id,
      returned: items.length,
      eligible: eligibleItems.length,
      filteredByDate,
      missingPubDate,
      stalePubDate,
      cutoff: new Date(cutoff).toISOString(),
    });
    let unresolved = 0;
    for (const [index, item] of eligibleItems.entries()) {
      if (index % 10 === 0) {
        this.logger.log({
          event: 'rss_links_resolving',
          queryId: query.id,
          processed: index,
          total: eligibleItems.length,
        });
      }
      let original: string | undefined;
      try {
        const input = new URL(httpUrl(item.googleUrl));
        if (input.hostname === 'news.google.com') {
          const [result] = await this.links.resolveMany([input.href], {
            ...locale,
            concurrency: 1,
            delayMs: 0,
            timeoutMs: this.settings.GOOGLE_NEWS_TIMEOUT_MS,
            fetch: (url, init) =>
              this.sourceFetch(String(url), init ?? {}, true),
          });
          if (this.gate.isPaused(this.source))
            throw new SourceRateLimitError(
              this.source,
              this.gate.pausedUntil(this.source),
            );
          if (result?.error) {
            const error = result.error;
            const code = 'code' in error ? error.code : undefined;
            if (
              [
                'HTTP_ERROR',
                'NETWORK_ERROR',
                'TIMEOUT',
                'ABORTED',
                'RESPONSE_TOO_LARGE',
              ].includes(String(code))
            ) {
              throw new RssPollError(
                'Google News link resolution failed',
                'status' in error ? error.status : undefined,
                items.length,
                unresolved + 1,
              );
            }
          } else original = result?.url;
        } else original = input.href;
        if (!original) {
          unresolved++;
          continue;
        }
        const canonicalUrl = canonicalPublisherUrl(original);
        articles.set(canonicalUrl, {
          canonicalUrl,
          title: item.title?.trim() || canonicalUrl,
          publisher: item.publisher,
          publishedAt: item.publishedAt,
        });
      } catch (error) {
        if (error instanceof SourceRateLimitError) {
          error.returned = items.length;
          error.unresolved = unresolved + 1;
        }
        if (
          error instanceof SourceRateLimitError ||
          error instanceof RssPollError
        )
          throw error;
        unresolved++;
      }
    }
    this.logger.log({
      event: 'rss_links_resolved',
      queryId: query.id,
      processed: eligibleItems.length,
      originals: articles.size,
      unresolved,
      filteredByDate,
    });
    return {
      httpStatus: response.status,
      returned: items.length,
      filteredByDate,
      unresolved,
      articles: [...articles.values()],
    };
  }
}
