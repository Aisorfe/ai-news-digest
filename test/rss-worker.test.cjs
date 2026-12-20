require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ConfigService } = require('@nestjs/config');
const { Logger } = require('@nestjs/common');
const {
  readRssWorkerConfig,
  validateRssWorkerEnvironment,
} = require('../dist/rss-worker/rss-worker.config');
const {
  SourceRequestGate,
  SourceRateLimitError,
  retryAfterDeadline,
} = require('../dist/rss-worker/polling/source-request-gate');
const {
  GoogleNewsRssAdapter,
  RssPollError,
} = require('../dist/rss-worker/polling/google-news-rss.adapter');
const {
  GoogleNewsBatchResolver,
} = require('../dist/rss-worker/polling/google-news-batch-resolver');
const {
  canonicalPublisherUrl,
} = require('../dist/rss-worker/polling/canonical-url');
const {
  RssWorkerService,
} = require('../dist/rss-worker/polling/rss-worker.service');
const {
  validateRanking,
} = require('../dist/rss-worker/ranking/ranking.service');
Logger.overrideLogger(false);

const config = (extra) =>
  new ConfigService({
    RSS_SOURCE_MIN_INTERVAL_MS: 5,
    RSS_RETRY_BASE_MS: 100,
    RSS_RETRY_MAX_MS: 10000,
    ...extra,
  });
const linkCache = () => {
  const entries = new Map();
  return {
    find: async (url) => entries.get(url),
    save: async (url, canonicalUrl) => entries.set(url, canonicalUrl),
    deleteExpired: async () => {},
  };
};
const query = (extra) => ({
  id: 'query-1',
  source: 'google_news_rss',
  queryText: 'Utah crime & courts',
  sourceParams: { hl: 'en-US', gl: 'US', ceid: 'US:en' },
  consecutiveFailures: 0,
  ...extra,
});
const recentPubDate = () => new Date(Date.now() - 60_000).toUTCString();
const feedItem = (link, pubDate = recentPubDate()) =>
  `<item><title>Article title</title><link>${link.replaceAll('&', '&amp;')}</link>${pubDate === null ? '' : `<pubDate>${pubDate}</pubDate>`}<source>Publisher</source></item>`;
const feed = (links) =>
  `<rss><channel>${links.map((link) => feedItem(link)).join('')}</channel></rss>`;
const googleUrl =
  'https://news.google.com/rss/articles/CBMiABCDEFGHIJKLMNOP1234567890';
const publisherUrl =
  'https://publisher.example/article?id=7&utm_source=google#section';
const emptyPoll = {
  returned: 0,
  filteredByDate: 0,
  unresolved: 0,
  httpStatus: 200,
  articles: [],
};

test('article ranking validates one integer score per ID in input order', () => {
  const ids = ['a1', 'a2'];
  assert.deepEqual(
    validateRanking(
      [
        { id: 'a1', score: 6 },
        { id: 'a2', score: 0 },
      ],
      ids,
    ),
    [6, 0],
  );
  for (const result of [
    [],
    [{ id: 'a1', score: 6 }],
    [
      { id: 'a2', score: 5 },
      { id: 'a1', score: 6 },
    ],
    ...[-1, 11, 6.5, '6'].map((score) => [
      { id: 'a1', score },
      { id: 'a2', score: 5 },
    ]),
  ]) {
    assert.throws(() => validateRanking(result, ids));
  }
});

test('worker configuration defaults and validation require article LLM credentials, not API auth', () => {
  const settings = readRssWorkerConfig({});
  assert.equal(settings.RSS_POLL_INTERVAL_MS, 60 * 60 * 1000);
  assert.equal(settings.RSS_WORKER_BATCH_SIZE, 5);
  assert.equal(settings.RSS_ARTICLE_MAX_AGE_HOURS, 24);
  assert.throws(() => readRssWorkerConfig({ RSS_SOURCE_MIN_INTERVAL_MS: 0 }));
  assert.throws(() => readRssWorkerConfig({ RSS_RETRY_MAX_MS: 1 }));
  assert.throws(() => readRssWorkerConfig({ RSS_ARTICLE_MAX_AGE_HOURS: 0 }));
  assert.throws(() => readRssWorkerConfig({ RSS_ARTICLE_MAX_AGE_HOURS: 8761 }));
  assert.throws(() =>
    readRssWorkerConfig({ GOOGLE_NEWS_RSS_URL: 'file:///tmp/feed.xml' }),
  );
  assert.ok(
    validateRssWorkerEnvironment({
      DATABASE_URL: 'postgresql://localhost/test',
      ROUTERAI_API_KEY: 'test-key',
      NODE_ENV: 'production',
      AUTH_MODE: 'mock',
      TOPIC_GENERATOR_MODE: 'routerai',
    }),
  );
});

test('canonical URL normalization removes fragments and tracking, preserves meaningful parameters', () => {
  assert.equal(
    canonicalPublisherUrl(
      'HTTPS://Publisher.Example:443/a?z=2&utm_source=x&id=7&fbclid=x#part',
    ),
    'https://publisher.example/a?id=7&z=2',
  );
  assert.throws(() => canonicalPublisherUrl(googleUrl));
  assert.throws(() => canonicalPublisherUrl('javascript:alert(1)'));
  assert.throws(() =>
    canonicalPublisherUrl('https://user:password@example.com/a'),
  );
});

test('RSS adapter builds locale/query, deduplicates originals and never fetches article text', async (t) => {
  const settings = config();
  const gate = new SourceRequestGate(settings);
  t.after(() => gate.stop());
  const adapter = new GoogleNewsRssAdapter(
    settings,
    gate,
    {
      async prepare() {
        return undefined;
      },
    },
    linkCache(),
  );
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    requests.push(url);
    return new Response(
      feed([
        publisherUrl,
        'https://publisher.example/article?id=7',
        googleUrl,
        '',
      ]),
    );
  });
  const result = await adapter.poll(query());
  assert.equal(requests.length, 1);
  const requested = new URL(requests[0]);
  assert.equal(
    requested.searchParams.get('q'),
    `${query().queryText} when:24h`,
  );
  assert.equal(requested.searchParams.get('hl'), 'en-US');
  assert.equal(result.returned, 4);
  assert.equal(result.filteredByDate, 0);
  assert.equal(result.unresolved, 2);
  assert.equal(result.articles.length, 1);
  assert.equal(
    result.articles[0].canonicalUrl,
    'https://publisher.example/article?id=7',
  );
  assert.ok(Date.now() - result.articles[0].publishedAt.getTime() < 120_000);
});

test('RSS adapter drops stale items and items without a valid pubDate before resolving links', async (t) => {
  const settings = config({ RSS_ARTICLE_MAX_AGE_HOURS: 24 });
  const gate = new SourceRequestGate(settings);
  t.after(() => gate.stop());
  let resolutionCalls = 0;
  const adapter = new GoogleNewsRssAdapter(
    settings,
    gate,
    {
      async prepare() {
        resolutionCalls++;
        return undefined;
      },
    },
    linkCache(),
  );
  const fresh = new Date(Date.now() - 23 * 60 * 60 * 1000).toUTCString();
  const stale = new Date(Date.now() - 25 * 60 * 60 * 1000).toUTCString();
  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(
        `<rss><channel>${feedItem('https://publisher.example/fresh', fresh)}${feedItem(googleUrl, stale)}${feedItem(googleUrl, null)}</channel></rss>`,
      ),
  );
  const result = await adapter.poll(query());
  assert.equal(result.returned, 3);
  assert.equal(result.filteredByDate, 2);
  assert.equal(result.unresolved, 0);
  assert.deepEqual(
    result.articles.map(({ canonicalUrl }) => canonicalUrl),
    ['https://publisher.example/fresh'],
  );
  assert.equal(resolutionCalls, 0);
});

test('source gate serializes concurrent requests and enforces a shared interval', async (t) => {
  const gate = new SourceRequestGate(
    config({ RSS_SOURCE_MIN_INTERVAL_MS: 20 }),
  );
  t.after(() => gate.stop());
  const times = [];
  t.mock.method(globalThis, 'fetch', async () => {
    times.push(Date.now());
    return new Response('ok');
  });
  await Promise.all(
    ['rss', 'google-page', 'rpc'].map((path) =>
      gate.request('google_news_rss', `https://news.google.com/${path}`),
    ),
  );
  assert.equal(times.length, 3);
  assert.ok(times[1] - times[0] >= 18);
  assert.ok(times[2] - times[1] >= 18);
});

test('Google resolution redirects share RSS throttle and stop at publisher URL without downloading it', async (t) => {
  const settings = config();
  const gate = new SourceRequestGate(settings);
  t.after(() => gate.stop());
  const adapter = new GoogleNewsRssAdapter(
    settings,
    gate,
    new GoogleNewsBatchResolver(),
    linkCache(),
  );
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, time: Date.now() });
    assert.equal(options.redirect, 'manual');
    assert.equal(new URL(url).hostname, 'news.google.com');
    if (new URL(url).pathname === '/rss/search')
      return new Response(feed([googleUrl]));
    if (new URL(url).pathname.startsWith('/rss/articles/'))
      return new Response('', {
        status: 302,
        headers: { location: googleUrl.replace('/rss/articles/', '/read/') },
      });
    return new Response('', {
      status: 302,
      headers: { location: publisherUrl },
    });
  });
  const result = await adapter.poll(query());
  assert.equal(requests.length, 3);
  assert.equal(
    result.articles[0].canonicalUrl,
    'https://publisher.example/article?id=7',
  );
  assert.ok(requests[1].time - requests[0].time >= 4);
  assert.ok(requests[2].time - requests[1].time >= 4);
  const repeated = await adapter.poll(
    query({ id: 'query-2', queryText: 'Another search query' }),
  );
  assert.equal(repeated.articles.length, 1);
  assert.equal(
    repeated.articles[0].canonicalUrl,
    result.articles[0].canonicalUrl,
  );
  assert.equal(requests.length, 4);
  assert.equal(new URL(requests[3].url).pathname, '/rss/search');
});

for (const limitSecondBatch of [false, true]) {
  const name = limitSecondBatch
    ? 'a batch RPC 429 preserves links resolved by the previous batch'
    : 'batch RPC deduplicates links, groups by ten and matches partial replies by tag';
  test(name, async (t) => {
    const settings = config({ RSS_SOURCE_MIN_INTERVAL_MS: 1 });
    const gate = new SourceRequestGate(settings);
    t.after(() => gate.stop());
    const warnLog = t.mock.method(gate.logger, 'warn', () => {});
    const cache = linkCache();
    const adapter = new GoogleNewsRssAdapter(
      settings,
      gate,
      new GoogleNewsBatchResolver(),
      cache,
    );
    const urls = Array.from({ length: 12 }, (_, index) => googleUrl + index);
    const pageIds = [];
    const batchSizes = [];
    const publisher = (id) => 'https://publisher.example/' + id;
    t.mock.method(globalThis, 'fetch', async (input, init) => {
      const url = new URL(input);
      if (url.pathname === '/rss/search')
        return new Response(feed([...urls, urls[0]]));

      if (init.method !== 'POST') {
        const id = url.pathname.split('/').at(-1);
        pageIds.push(id);
        return new Response(
          `<div data-n-a-id="${id}" data-n-a-ts="123" data-n-a-sg="sig-${id}"></div>`,
        );
      }

      assert.match(url.pathname, /\/batchexecute$/);
      const [operations] = JSON.parse(init.body.get('f.req'));
      batchSizes.push(operations.length);
      if (limitSecondBatch && batchSizes.length === 2)
        return new Response('', {
          status: 429,
          headers: { 'Retry-After': '5' },
        });
      const rows = operations
        .map(([rpcId, payload, , tag]) => {
          const [type, , id, timestamp, signature] = JSON.parse(payload);
          assert.equal(type, 'garturlreq');
          assert.equal(timestamp, 123);
          assert.equal(signature, 'sig-' + id);
          return [
            'wrb.fr',
            rpcId,
            JSON.stringify(['garturlres', publisher(id)]),
            null,
            tag,
          ];
        })
        .reverse();
      if (batchSizes.length === 1) rows[0][2] = null;
      return new Response(")]}'\n\n" + JSON.stringify(rows));
    });

    if (limitSecondBatch) {
      await assert.rejects(adapter.poll(query()), SourceRateLimitError);
      assert.equal(warnLog.mock.calls[0].arguments[0].phase, 'batch_rpc');
      assert.equal(await cache.find(urls[0]), publisher(pageIds[0]));
      assert.equal(await cache.find(urls[10]), undefined);
    } else {
      const result = await adapter.poll(query());
      assert.equal(result.unresolved, 1);
      assert.deepEqual(
        result.articles.map((article) => article.canonicalUrl),
        pageIds.filter((_, index) => index !== 9).map(publisher),
      );
      for (const [index, url] of urls.entries())
        assert.equal(
          await cache.find(url),
          index === 9 ? undefined : publisher(pageIds[index]),
        );
    }

    assert.equal(pageIds.length, 12);
    assert.deepEqual(batchSizes, [10, 2]);
  });
}

test('429 during Google link resolution pauses the whole source and honors Retry-After', async (t) => {
  const settings = config();
  const gate = new SourceRequestGate(settings);
  t.after(() => gate.stop());
  const debugLog = t.mock.method(gate.logger, 'debug', () => {});
  const warnLog = t.mock.method(gate.logger, 'warn', () => {});
  const adapter = new GoogleNewsRssAdapter(
    settings,
    gate,
    new GoogleNewsBatchResolver(),
    linkCache(),
  );
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () =>
    ++requests === 1
      ? new Response(feed([googleUrl]))
      : new Response('', { status: 429, headers: { 'Retry-After': '5' } }),
  );
  const start = Date.now();
  await assert.rejects(adapter.poll(query()), (error) => {
    assert.ok(error instanceof SourceRateLimitError);
    assert.equal(error.returned, 1);
    assert.ok(error.pausedUntil >= start + 5000);
    return true;
  });
  await assert.rejects(
    gate.request('google_news_rss', 'https://news.google.com/rss/search'),
    SourceRateLimitError,
  );
  assert.equal(requests, 2);
  assert.equal(debugLog.mock.callCount(), 1);
  assert.equal(debugLog.mock.calls[0].arguments[0].kind, 'rss_search');
  assert.equal(warnLog.mock.callCount(), 1);
  const [limited] = warnLog.mock.calls[0].arguments;
  assert.equal(limited.kind, 'resolve_original');
  assert.equal(limited.phase, 'article_page');
  assert.equal(limited.status, 429);
  assert.equal(limited.retryAfter, '5');
  const now = Date.parse('2026-01-01T00:00:00Z');
  assert.equal(
    retryAfterDeadline('Thu, 01 Jan 2026 00:01:00 GMT', now),
    now + 60000,
  );
});

test('non-429 HTTP errors and malformed RSS are poll failures', async (t) => {
  const settings = config();
  const gate = new SourceRequestGate(settings);
  t.after(() => gate.stop());
  const adapter = new GoogleNewsRssAdapter(
    settings,
    gate,
    new GoogleNewsBatchResolver(),
    linkCache(),
  );
  let status = 503;
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('<html>not RSS</html>', { status }),
  );
  await assert.rejects(
    adapter.poll(query()),
    (error) => error instanceof RssPollError && error.status === 503,
  );
  status = 200;
  await assert.rejects(
    adapter.poll(query()),
    (error) => error instanceof RssPollError && error.status === 200,
  );
});

test('concurrent cycle calls share one batch; both queries use the configured interval', async () => {
  const settings = config();
  const gate = new SourceRequestGate(settings);
  let batches = 0;
  let active = 0;
  let maxActive = 0;
  const intervals = [];
  const repository = {
    async findDue(limit) {
      batches++;
      assert.equal(limit, 5);
      return [query(), query({ id: 'query-2' })];
    },
    async saveSuccess(_q, _poll, interval) {
      intervals.push(interval);
      return { created: 0, linked: 0 };
    },
  };
  const adapter = {
    source: 'google_news_rss',
    async poll() {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active--;
      return emptyPoll;
    },
  };
  const worker = new RssWorkerService(settings, repository, adapter, gate);
  const first = worker.runOnce();
  const second = worker.runOnce();
  assert.equal(first, second);
  await Promise.all([first, second]);
  assert.equal(batches, 1);
  assert.equal(maxActive, 1);
  assert.deepEqual(intervals, [3600000, 3600000]);
  await worker.beforeApplicationShutdown();
});

test('poll failure gets exponential backoff; 429 defers source and skips remaining batch entries', async () => {
  const settings = config();
  const gate = new SourceRequestGate(settings);
  const failures = [];
  let polls = 0;
  const repository = {
    async findDue() {
      return [query({ consecutiveFailures: 2 }), query({ id: 'second' })];
    },
    async saveFailure(...args) {
      failures.push(args);
    },
  };
  const worker = new RssWorkerService(
    settings,
    repository,
    {
      source: 'google_news_rss',
      async poll() {
        polls++;
        throw new SourceRateLimitError('google_news_rss', Date.now() + 5000);
      },
    },
    gate,
  );
  await worker.runOnce();
  assert.equal(polls, 1);
  assert.equal(failures[0][1], 429);
  assert.ok(failures[0][2] instanceof Date);
  assert.equal(failures[0][2].getTime(), failures[0][3].getTime());
  await worker.beforeApplicationShutdown();
  const secondGate = new SourceRequestGate(settings);
  const before = Date.now();
  const secondWorker = new RssWorkerService(
    settings,
    {
      async findDue() {
        return [query({ consecutiveFailures: 2 })];
      },
      async saveFailure(...args) {
        failures.push(args);
      },
    },
    {
      source: 'google_news_rss',
      async poll() {
        throw new RssPollError('Invalid RSS', 200);
      },
    },
    secondGate,
  );
  await secondWorker.runOnce();
  assert.equal(failures[1][1], 200);
  assert.ok(failures[1][2].getTime() >= before + 400);
  await secondWorker.beforeApplicationShutdown();
});

test('shutdown aborts in-flight HTTP, drains the loop and does not record cancellation as a poll failure', async (t) => {
  const settings = config();
  const gate = new SourceRequestGate(settings);
  let started;
  const ready = new Promise((resolve) => {
    started = resolve;
  });
  t.mock.method(
    globalThis,
    'fetch',
    (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener(
          'abort',
          () => reject(init.signal.reason),
          { once: true },
        );
        started();
      }),
  );
  let failures = 0;
  const worker = new RssWorkerService(
    settings,
    {
      async findDue() {
        return [query()];
      },
      async saveFailure() {
        failures++;
      },
    },
    {
      source: 'google_news_rss',
      async poll() {
        await gate.request(
          'google_news_rss',
          'https://news.google.com/rss/search',
        );
        return emptyPoll;
      },
    },
    gate,
  );
  const loop = worker.run();
  await ready;
  await worker.beforeApplicationShutdown();
  await loop;
  assert.equal(failures, 0);
});
