import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  GoogleNewsBatchResolver,
  GoogleNewsResponseError,
  type ResolutionPhase,
} from './google-news-batch-resolver';
import {
  buildGoogleNewsFeedUrl,
  googleNewsLocale,
  parseGoogleNewsFeed,
} from '../../article-resolver/rss-feed';
import { readHttpBody } from '../../article-resolver/http-body';
import { httpUrl } from '../../article-resolver/article-resolver.types';
import { canonicalPublisherUrl } from './canonical-url';
import { GoogleNewsLinkCacheRepository } from './google-news-link-cache.repository';
import { rssWorkerSettings } from '../rss-worker.config';
import { SourceRateLimitError, SourceRequestGate } from './source-request-gate';
import type { DueSearchQuery, RssPollResult } from './rss-worker.types';

const linkBatchSize = 10;

export class RssPollError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly returned = 0,
    readonly unresolved = 0,
    options?: ErrorOptions,
  ) {
    super(message, options);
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
    private readonly links: GoogleNewsBatchResolver,
    private readonly linkCache: GoogleNewsLinkCacheRepository,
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
    phase: ResolutionPhase | undefined,
    queryId: string,
  ): Promise<Response> {
    let url = new URL(httpUrl(input));
    let request = { ...init };
    for (let hop = 0; hop <= 5; hop++) {
      if (!this.isSource(url))
        throw new RssPollError('Unexpected RSS source redirect');
      const headers = new Headers(request.headers);
      if (
        phase &&
        url.origin === 'https://news.google.com' &&
        this.settings.GOOGLE_NEWS_SOCS
      )
        headers.append('Cookie', `SOCS=${this.settings.GOOGLE_NEWS_SOCS}`);
      const response = await this.gate.request(
        this.source,
        url.href,
        { ...request, headers },
        phase
          ? this.settings.GOOGLE_NEWS_TIMEOUT_MS
          : this.settings.RSS_TIMEOUT_MS,
        phase
          ? { queryId, kind: 'resolve_original', phase }
          : { queryId, kind: 'rss_search' },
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
      if (next.hostname === 'consent.google.com')
        throw new RssPollError(
          'Google News requires a consent choice',
          response.status,
        );
      if (!this.isSource(next)) {
        if (phase !== 'article_page')
          throw new RssPollError(
            'Google News request redirected outside the source',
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
    await this.linkCache.deleteExpired();
    const locale = googleNewsLocale(query.sourceParams);
    const searchText = `${query.queryText} when:${this.settings.RSS_ARTICLE_MAX_AGE_HOURS}h`;
    const standard = new URL(buildGoogleNewsFeedUrl(searchText, locale));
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
      undefined,
      query.id,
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
    const canonicalUrls = new Map<string, string>();
    const cachedUrls = new Set<string>();
    const pending: string[] = [];
    const inputs = eligibleItems.map((item) => {
      try {
        return new URL(httpUrl(item.googleUrl));
      } catch {
        return undefined;
      }
    });
    const googleUrls = new Set(
      inputs.flatMap((url) =>
        url?.hostname === 'news.google.com' ? [url.href] : [],
      ),
    );
    for (const googleUrl of googleUrls) {
      const cached = await this.linkCache.find(googleUrl);
      if (cached) {
        canonicalUrls.set(googleUrl, cached);
        cachedUrls.add(googleUrl);
      } else {
        pending.push(googleUrl);
      }
    }

    let batchPosts = 0;
    let rpcOperations = 0;
    let rpcResolved = 0;
    let resolutionFailures = 0;
    const fetch = (url: string, init: RequestInit, phase: ResolutionPhase) =>
      this.sourceFetch(url, init, phase, query.id);
    const resolutionFailed = (error: unknown): never => {
      if (error instanceof SourceRateLimitError) {
        error.returned = items.length;
        error.unresolved = resolutionFailures + 1;
        throw error;
      }
      throw new RssPollError(
        'Google News link resolution failed',
        error instanceof GoogleNewsResponseError ||
          error instanceof RssPollError
          ? error.status
          : undefined,
        items.length,
        resolutionFailures + 1,
        { cause: error },
      );
    };

    for (let index = 0; index < pending.length; index += linkBatchSize) {
      this.logger.log({
        event: 'rss_links_resolving',
        queryId: query.id,
        processed: index,
        total: pending.length,
      });
      const operations = new Map<string, unknown[]>();
      for (const googleUrl of pending.slice(index, index + linkBatchSize)) {
        const prepared = await this.links
          .prepare(googleUrl, locale, fetch)
          .catch(resolutionFailed);
        if (!prepared) {
          resolutionFailures++;
        } else if ('canonicalUrl' in prepared) {
          await this.linkCache.save(googleUrl, prepared.canonicalUrl);
          canonicalUrls.set(googleUrl, prepared.canonicalUrl);
        } else {
          operations.set(googleUrl, prepared.args);
        }
      }
      if (!operations.size) continue;
      const resolved = await this.links
        .resolve(operations, fetch)
        .catch(resolutionFailed);
      batchPosts++;
      rpcOperations += operations.size;
      rpcResolved += resolved.size;
      resolutionFailures += operations.size - resolved.size;
      for (const [googleUrl, canonicalUrl] of resolved) {
        await this.linkCache.save(googleUrl, canonicalUrl);
        canonicalUrls.set(googleUrl, canonicalUrl);
      }
      this.logger.log({
        event: 'rss_batch_rpc_resolved',
        queryId: query.id,
        operations: operations.size,
        resolved: resolved.size,
      });
    }

    let unresolved = 0;
    let cacheHits = 0;
    for (const [index, item] of eligibleItems.entries()) {
      const input = inputs[index];
      let canonicalUrl: string | undefined;
      if (input?.hostname === 'news.google.com') {
        canonicalUrl = canonicalUrls.get(input.href);
        if (cachedUrls.has(input.href)) cacheHits++;
      } else if (input) {
        try {
          canonicalUrl = canonicalPublisherUrl(input.href);
        } catch {
          // Invalid or unsupported publisher URL.
        }
      }
      if (!canonicalUrl) {
        unresolved++;
        continue;
      }
      articles.set(canonicalUrl, {
        canonicalUrl,
        title: item.title?.trim() || canonicalUrl,
        publisher: item.publisher,
        publishedAt: item.publishedAt,
      });
    }
    this.logger.log({
      event: 'rss_links_resolved',
      queryId: query.id,
      processed: eligibleItems.length,
      originals: articles.size,
      cacheHits,
      batchPosts,
      rpcOperations,
      rpcResolved,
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
