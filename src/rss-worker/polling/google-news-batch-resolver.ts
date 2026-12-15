import { Injectable } from '@nestjs/common';
import { readHttpBody } from '../../article-resolver/http-body';
import type { googleNewsLocale } from '../../article-resolver/rss-feed';
import { canonicalPublisherUrl } from './canonical-url';

export type ResolutionPhase = 'article_page' | 'batch_rpc';
type Locale = ReturnType<typeof googleNewsLocale>;
type SourceFetch = (
  url: string,
  init: RequestInit,
  phase: ResolutionPhase,
) => Promise<Response>;

const origin = 'https://news.google.com';
const rpcId = 'Fbv4je';
const rpcUrl = `${origin}/_/DotsSplashUi/data/batchexecute?rpcids=${rpcId}`;
const maxBodyBytes = 5_000_000;

type PreparedLink = { canonicalUrl: string } | { args: unknown[] };

export class GoogleNewsResponseError extends Error {
  constructor(
    readonly status: number,
    phase: ResolutionPhase,
  ) {
    super(`Google News ${phase} returned HTTP ${status}`);
  }
}

function publisherUrl(value: string): string | undefined {
  try {
    return canonicalPublisherUrl(value);
  } catch {
    return undefined;
  }
}

async function readResponse(response: Response, phase: ResolutionPhase) {
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new GoogleNewsResponseError(response.status, phase);
  }
  return readHttpBody(response, maxBodyBytes);
}

@Injectable()
export class GoogleNewsBatchResolver {
  async prepare(
    googleUrl: string,
    locale: Locale,
    fetch: SourceFetch,
  ): Promise<PreparedLink | undefined> {
    const input = new URL(googleUrl);
    const id = /^\/(?:read|articles|rss\/articles)\/([\w-]{20,})\/?$/.exec(
      input.pathname,
    )?.[1];
    if (input.origin !== origin || !id) return undefined;

    const pageUrl = new URL(`/rss/articles/${id}`, origin);
    pageUrl.search = new URLSearchParams(locale).toString();
    const response = await fetch(pageUrl.href, {}, 'article_page');
    const page = await readResponse(response, 'article_page');
    if (response.url) {
      const canonicalUrl = publisherUrl(response.url);
      if (canonicalUrl) return { canonicalUrl };
    }

    for (const [tag] of page.matchAll(/<[^>]*\bdata-n-a-id=[^>]*>/g)) {
      const attrs = Object.fromEntries(
        [...tag.matchAll(/\bdata-n-a-(id|ts|sg)=["']([^"']*)["']/g)].map(
          ([, key, value]) => [key, value],
        ),
      );
      if (attrs.id !== id || !attrs.sg || !/^\d+$/.test(attrs.ts ?? ''))
        continue;

      const { hl, gl, ceid } = locale;
      // Preserve the wire format used by google-news-url-resolver.
      const context = [
        [
          hl,
          gl,
          ['FINANCE_TOP_INDICES', 'WEB_TEST_1_0_0'],
          null,
          null,
          1,
          1,
          ceid,
          null,
          180,
          null,
          null,
          null,
          null,
          null,
          0,
          null,
          null,
          [1608992183, 723341000],
        ],
        hl,
        gl,
        1,
        [2, 3, 4, 8],
        1,
        0,
        '655000234',
        0,
        0,
        null,
        0,
      ];
      return { args: ['garturlreq', context, id, Number(attrs.ts), attrs.sg] };
    }

    return undefined;
  }

  async resolve(
    operations: ReadonlyMap<string, unknown[]>,
    fetch: SourceFetch,
  ): Promise<Map<string, string>> {
    const tagged = new Map(
      [...operations].map(([url, args], index) => [
        String(index + 1),
        { url, args },
      ]),
    );
    const batch = [...tagged].map(([tag, { args }]) => [
      rpcId,
      JSON.stringify(args),
      null,
      tag,
    ]);
    const response = await fetch(
      rpcUrl,
      {
        method: 'POST',
        body: new URLSearchParams({ 'f.req': JSON.stringify([batch]) }),
      },
      'batch_rpc',
    );
    const body = await readResponse(response, 'batch_rpc');

    const resolved = new Map<string, string>();
    let hasOperationReply = false;
    for (const line of body.split('\n')) {
      if (!line.startsWith('[[')) continue;
      let rows: unknown[];
      try {
        rows = JSON.parse(line) as unknown[];
      } catch {
        continue;
      }
      for (const row of rows) {
        if (!Array.isArray(row) || row[0] !== 'wrb.fr' || row[1] !== rpcId)
          continue;
        const operation = tagged.get(row.at(-1));
        if (!operation) continue;
        hasOperationReply = true;
        if (typeof row[2] !== 'string') continue;
        try {
          const result: unknown = JSON.parse(row[2]);
          if (
            Array.isArray(result) &&
            result[0] === 'garturlres' &&
            typeof result[1] === 'string'
          ) {
            const canonicalUrl = publisherUrl(result[1]);
            if (canonicalUrl) resolved.set(operation.url, canonicalUrl);
          }
        } catch {
          // Other operations in the response may still have usable URLs.
        }
      }
    }
    if (!hasOperationReply)
      throw new Error(
        'Google News batch response has no recognizable operation replies',
      );
    return resolved;
  }
}
