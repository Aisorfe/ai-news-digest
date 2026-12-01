require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ConfigService } = require('@nestjs/config');
const {
  ArticleResolverService,
} = require('../dist/article-resolver/article-resolver.service');
const {
  GoogleNewsLinksService,
} = require('../dist/article-resolver/google-news-links.service');
const {
  parseGoogleNewsFeed,
  buildGoogleNewsFeedUrl,
} = require('../dist/article-resolver/rss-feed');
const {
  readArticleResolverConfig,
} = require('../dist/article-resolver/article-resolver.config');
const { checkUrl } = require('../dist/article-resolver/article-inspector');
const { readHttpBody } = require('../dist/article-resolver/http-body');

const googleUrl =
  'https://news.google.com/rss/articles/CBMiABCDEFGHIJKLMNOP1234567890';
const publisherUrl = 'https://93.184.216.34/news/article';
const paragraph =
  'The company announced a new research project on Monday. Its scientists described the findings and explained how the technology could change future products. Independent analysts reviewed the results and discussed the implications for customers and investors. ';
const articleHtml = `<title>A research project</title><article>${`<p>${paragraph}</p>`.repeat(10)}</article>`;
const feed = `<rss version="2.0"><channel><item><title><![CDATA[Research &amp; science]]></title><link>${googleUrl}?hl=en-US&amp;gl=US</link><source url="https://publisher.example">Publisher &#38; science</source><pubDate>Mon, 23 Nov 2026 10:00:00 GMT</pubDate></item></channel></rss>`;
const service = (links) =>
  new ArticleResolverService(
    new ConfigService({
      ARTICLE_BROWSER_ENABLED: false,
      GOOGLE_NEWS_DELAY_MS: 0,
    }),
    links ?? new GoogleNewsLinksService(),
  );

test('RSS parser supports CDATA, entities, publisher and date and accepts an empty feed', () => {
  const [item] = parseGoogleNewsFeed(feed);
  assert.equal(item.title, 'Research & science');
  assert.equal(item.publisher, 'Publisher & science');
  assert.equal(item.googleUrl, googleUrl + '?hl=en-US&gl=US');
  assert.equal(item.publishedAt.toISOString(), '2026-11-23T10:00:00.000Z');
  assert.deepEqual(parseGoogleNewsFeed('<rss><channel></channel></rss>'), []);
  assert.throws(() => parseGoogleNewsFeed('<html>Blocked</html>'), /RSS/);
  assert.throws(
    () => parseGoogleNewsFeed('<rss><channel><item></item></channel></rss>'),
    /missing/,
  );
  assert.throws(
    () => parseGoogleNewsFeed('<rss><channel><item></channel></rss>'),
    /incomplete/,
  );
});

test('RSS query is URL encoded and edition is derived from locale', () => {
  const url = new URL(
    buildGoogleNewsFeedUrl(' Utah crime & courts ', { hl: 'fr-FR', gl: 'FR' }),
  );
  assert.equal(url.origin + url.pathname, 'https://news.google.com/rss/search');
  assert.equal(url.searchParams.get('q'), 'Utah crime & courts');
  assert.equal(url.searchParams.get('ceid'), 'FR:fr');
  assert.throws(() => buildGoogleNewsFeedUrl('  '));
  assert.throws(() => buildGoogleNewsFeedUrl('query', { hl: 42 }), /locale/);
});

test('resolver configuration rejects invalid booleans and numeric limits', () => {
  assert.equal(readArticleResolverConfig({}).ARTICLE_MIN_WORDS, 200);
  assert.equal(
    readArticleResolverConfig({ ARTICLE_BROWSER_ENABLED: 'false' })
      .ARTICLE_BROWSER_ENABLED,
    false,
  );
  assert.throws(() =>
    readArticleResolverConfig({ ARTICLE_BROWSER_ENABLED: 'no' }),
  );
  assert.throws(() => readArticleResolverConfig({ ARTICLE_MIN_WORDS: 0 }));
  assert.throws(() => readArticleResolverConfig({ GOOGLE_NEWS_DELAY_MS: -1 }));
});

test('Google News resolver loads through native ESM and preserves redirect results', async () => {
  let calls = 0;
  const results = await new GoogleNewsLinksService().resolveMany([googleUrl], {
    delayMs: 0,
    fetch: async () => {
      calls++;
      const response = new Response('', { status: 200 });
      Object.defineProperty(response, 'url', { value: publisherUrl });
      return response;
    },
  });
  assert.equal(calls, 1);
  assert.equal(results[0].url, publisherUrl);
  assert.equal(results[0].method, 'http-redirect');
});

test('Google News resolver preserves signature/RPC protocol and rate-limit metadata', async () => {
  const links = new GoogleNewsLinksService();
  const id = googleUrl.split('/').at(-1);
  const rpcPayload = JSON.stringify([
    ['wrb.fr', 'Fbv4je', JSON.stringify(['garturlres', publisherUrl])],
  ]);
  const calls = [];
  const results = await links.resolveMany([googleUrl], {
    delayMs: 0,
    fetch: async (url, init) => {
      calls.push({ url, init });
      return calls.length === 1
        ? new Response(
            `<div data-n-a-id="${id}" data-n-a-ts="123456" data-n-a-sg="signature"></div>`,
          )
        : new Response(`)]}'\n\n${rpcPayload}\n`);
    },
  });
  assert.equal(results[0].url, publisherUrl);
  assert.equal(results[0].method, 'google-news-rpc');
  assert.match(calls[1].url, /batchexecute\?rpcids=Fbv4je/);
  assert.equal(calls[1].init.method, 'POST');
  const request = JSON.parse(
    JSON.parse(calls[1].init.body.get('f.req'))[0][0][1],
  );
  assert.equal(request[0], 'garturlreq');
  assert.equal(request[2], id);
  assert.equal(request[3], 123456);
  const rateLimited = await links.resolveMany([googleUrl], {
    delayMs: 0,
    fetch: async () =>
      new Response('', { status: 429, headers: { 'Retry-After': '60' } }),
  });
  assert.equal(rateLimited[0].error.code, 'RATE_LIMITED');
  assert.equal(rateLimited[0].error.retryAfter, 60);
});

test('batch preserves order and per-item resolution failures without dropping successful articles', async (t) => {
  const resolver = service({
    async resolveMany(urls, options) {
      assert.deepEqual(urls, [googleUrl, 'invalid']);
      assert.equal(options.concurrency, 1);
      assert.equal(options.timeoutMs, 15000);
      return [
        { url: publisherUrl, method: 'google-news-rpc' },
        {
          error: Object.assign(new Error('Rate limited'), {
            code: 'RATE_LIMITED',
            status: 429,
            retryAfter: 30,
          }),
        },
      ];
    },
  });
  t.after(() => resolver.closeBrowser());
  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(articleHtml, { headers: { 'content-type': 'text/html' } }),
  );
  const result = await resolver.resolveAndFetch([
    { googleUrl, title: 'First' },
    { googleUrl: 'invalid', title: 'Second' },
  ]);
  assert.equal(result.length, 2);
  assert.equal(result[0].inspection.articleTextPresent, true);
  assert.equal(result[0].inspection.retrievalMethod, 'http');
  assert.match(result[0].inspection.text, /research project/);
  assert.equal(result[1].title, 'Second');
  assert.equal(result[1].error.retryAfter, 30);
  assert.equal(result[1].inspection.classification, 'unresolved');
  assert.deepEqual(await resolver.resolveAndFetch([]), []);
});

test('searchAndFetch composes RSS retrieval, URL resolution and article extraction', async (t) => {
  const resolver = service({
    async resolveMany() {
      return [{ url: publisherUrl, method: 'http-redirect' }];
    },
  });
  t.after(() => resolver.onApplicationShutdown());
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    urls.push(url);
    return new Response(url.includes('/rss/search') ? feed : articleHtml, {
      headers: {
        'content-type': url.includes('/rss/search')
          ? 'application/rss+xml'
          : 'text/html',
      },
    });
  });
  const results = await resolver.searchAndFetch('Utah crime');
  assert.equal(urls.length, 2);
  assert.equal(new URL(urls[0]).searchParams.get('q'), 'Utah crime');
  assert.equal(urls[1], publisherUrl);
  assert.equal(results[0].inspection.articleTextPresent, true);
  assert.equal(results[0].publisher, 'Publisher & science');
});

test('feed HTTP failures are surfaced, not silently treated as an empty feed', async (t) => {
  const resolver = service();
  t.after(() => resolver.closeBrowser());
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('', { status: 503 }),
  );
  await assert.rejects(
    resolver.fetchFeed('Utah crime'),
    (error) => error.status === 503,
  );
});

test('body size is bounded, non-HTTP URLs do not reach fetch and request failures stay unknown', async (t) => {
  await assert.rejects(readHttpBody(new Response('too large'), 2), /limit/);
  let calls = 0;
  const result = await checkUrl('file:///etc/passwd', {
    fetchImpl: async () => {
      calls++;
      throw new Error('Must not fetch');
    },
  });
  assert.equal(calls, 0);
  assert.equal(result.classification, 'request_failed');
  assert.equal(result.articleTextPresent, null);
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Network failed');
  });
  const resolver = service();
  t.after(() => resolver.closeBrowser());
  const failure = await resolver.fetchArticle(publisherUrl);
  assert.equal(failure.articleTextPresent, null);
  assert.equal(failure.retrievalMethod, null);
});

test('Nest resolver module exports the service and performs no work at startup', async (t) => {
  const { Module } = require('@nestjs/common');
  const { ConfigModule } = require('@nestjs/config');
  const { NestFactory } = require('@nestjs/core');
  const {
    ArticleResolverModule,
  } = require('../dist/article-resolver/article-resolver.module');
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requests++;
    throw new Error('No requests expected');
  });
  class TestModule {}
  Module({
    imports: [
      ConfigModule.forRoot({ ignoreEnvFile: true }),
      ArticleResolverModule,
    ],
  })(TestModule);
  const app = await NestFactory.createApplicationContext(TestModule, {
    logger: false,
    abortOnError: false,
  });
  assert.ok(app.get(ArticleResolverService) instanceof ArticleResolverService);
  await app.close();
  assert.equal(requests, 0);
});

test('Puppeteer dependency loads through native ESM without launching a browser', async () => {
  const { default: puppeteer } = await import('puppeteer');
  assert.equal(typeof puppeteer.launch, 'function');
});
