require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ConfigService } = require('@nestjs/config');
const { Logger } = require('@nestjs/common');
const {
  ArticleProcessingService,
} = require('../dist/rss-worker/article-processing/article-processing.service');
const {
  ArticleProcessingRepository,
} = require('../dist/rss-worker/article-processing/article-processing.repository');

Logger.overrideLogger(false);

const article = (id) => ({
  id,
  canonicalUrl: `https://publisher.example/${id}`,
  title: id,
  publishedAt: new Date(),
  leaseToken: `2026-11-30 20:00:00.${id === 'a' ? '1' : '2'}+00`,
});

test('repository normalizes raw PostgreSQL publication timestamp strings', async () => {
  const repository = new ArticleProcessingRepository({
    db: {
      async execute() {
        return {
          rows: [
            {
              ...article('a'),
              publishedAt: '2026-11-30 20:00:00+00',
            },
          ],
        };
      },
    },
  });
  const [claimed] = await repository.claim(1, 300000);
  assert.ok(claimed.publishedAt instanceof Date);
  assert.equal(claimed.publishedAt.toISOString(), '2026-11-30T20:00:00.000Z');
});

test('article worker skips expired publications before fetching their text', async () => {
  const expired = {
    ...article('a'),
    publishedAt: new Date(Date.now() - 3 * 60 * 60 * 1000),
  };
  const skipped = [];
  const service = new ArticleProcessingService(
    new ConfigService({ RSS_ARTICLE_MAX_AGE_HOURS: 2 }),
    {
      claim: async () => [expired],
      async finishWithoutText(value, status, reason) {
        skipped.push([value, status, reason]);
        return true;
      },
    },
    { fetchArticle: async () => assert.fail('Expired publication fetched') },
  );
  assert.equal(await service.runOnce(), true);
  assert.deepEqual(skipped, [[expired, 'skipped', 'publication_too_old']]);
  await service.beforeApplicationShutdown();
});

test(
  'article pool refills a free slot while other articles are still running',
  { timeout: 2000 },
  async () => {
    const queue = ['a', 'b', 'c'].map(article);
    const releases = new Map();
    const service = new ArticleProcessingService(
      new ConfigService({ ARTICLE_WORKER_CONCURRENCY: 2 }),
      {
        async claim(limit) {
          return queue.splice(0, limit);
        },
        async finishWithoutText() {
          return true;
        },
      },
      {
        async fetchArticle(url) {
          const id = url.split('/').at(-1);
          await new Promise((resolve) => releases.set(id, resolve));
          return {
            articleTextPresent: false,
            classification: 'insufficient_text',
            evidence: [],
          };
        },
      },
    );
    const running = service.run();
    const tick = () => new Promise((resolve) => setImmediate(resolve));
    try {
      await tick();
      assert.deepEqual([...releases.keys()], ['a', 'b']);
      releases.get('a')();
      await tick();
      assert.ok(releases.has('c'), 'c should start while b is still blocked');
    } finally {
      for (const release of releases.values()) release();
      await service.beforeApplicationShutdown();
      await running;
    }
  },
);

test('article cycle claims at most the configured concurrency and processes in parallel', async () => {
  let active = 0;
  let maximum = 0;
  const completed = [];
  const searches = [];
  let matcherCalls = 0;
  const releases = [];
  const resolver = {
    fetchArticle: async (_url, options) => {
      assert.deepEqual(options, { browser: false });
      active++;
      maximum = Math.max(maximum, active);
      await new Promise((resolve) => releases.push(resolve));
      active--;
      return {
        classification: 'article_text_found',
        articleTextPresent: true,
        retrievalMethod: 'http',
        evidence: [],
        text: 'Article body',
        wordCount: 2,
        attempts: { http: {} },
      };
    },
  };
  const repository = {
    async claim(limit, leaseMs) {
      assert.equal(limit, 2);
      assert.equal(leaseMs, 300000);
      return [article('a'), article('b')];
    },
    async complete(value, output, eventId) {
      completed.push([
        value.id,
        output.extractedText,
        output.summaryStandard,
        output.eventTitle,
        output.summaryShort,
        output.embedding.length,
        eventId,
      ]);
      return {
        saved: true,
        eventId: eventId ?? `new-event-${value.id}`,
        eventCreated: eventId === null,
      };
    },
  };
  const service = new ArticleProcessingService(
    new ConfigService({ ARTICLE_WORKER_CONCURRENCY: 2 }),
    repository,
    resolver,
    {
      async summarize(input) {
        assert.equal(input.body, 'Article body');
        return {
          short: 'Event happens',
          occurredAt: null,
          newsType: 'current_event',
          standard: 'An event happened. It had an impact.',
        };
      },
    },
    {
      model: 'qwen/qwen3-embedding-8b',
      async embed(summary) {
        assert.equal(summary, 'An event happened. It had an impact.');
        return Array(1024).fill(0.5);
      },
    },
    {
      async findNearest(embedding, limit) {
        searches.push([embedding.length, limit]);
        return [];
      },
    },
    {
      async match() {
        matcherCalls++;
        return null;
      },
    },
  );
  const running = service.runOnce();
  while (releases.length < 2)
    await new Promise((resolve) => setImmediate(resolve));
  assert.equal(maximum, 2);
  releases.splice(0).forEach((release) => release());
  await running;
  assert.deepEqual(completed.sort(), [
    [
      'a',
      'Article body',
      'An event happened. It had an impact.',
      'a',
      'Event happens',
      1024,
      null,
    ],
    [
      'b',
      'Article body',
      'An event happened. It had an impact.',
      'b',
      'Event happens',
      1024,
      null,
    ],
  ]);
  assert.deepEqual(searches, [
    [1024, 5],
    [1024, 5],
  ]);
  assert.equal(matcherCalls, 0);
  await service.beforeApplicationShutdown();
});

test('overlapping article cycles share one claim operation', async () => {
  let claims = 0;
  let release;
  const repository = {
    async claim() {
      claims++;
      await new Promise((resolve) => (release = resolve));
      return [];
    },
  };
  const service = new ArticleProcessingService(
    new ConfigService(),
    repository,
    { fetchArticle: async () => assert.fail('nothing was claimed') },
    { summarize: async () => assert.fail('nothing was summarized') },
    { embed: async () => assert.fail('nothing was embedded') },
    { findNearest: async () => assert.fail('nothing was searched') },
    { match: async () => assert.fail('nothing was matched') },
  );
  const first = service.runOnce();
  const second = service.runOnce();
  assert.strictEqual(first, second);
  while (!release) await new Promise((resolve) => setImmediate(resolve));
  release();
  await first;
  assert.equal(claims, 1);
  await service.beforeApplicationShutdown();
});

test('missing article text is skipped and retrieval failure is failed', async () => {
  const outcomes = [];
  const claimed = [article('a'), article('b')];
  const service = new ArticleProcessingService(
    new ConfigService({ ARTICLE_WORKER_CONCURRENCY: 2 }),
    {
      async claim() {
        return claimed;
      },
      async finishWithoutText(value, status, reason) {
        outcomes.push([value.id, status, reason]);
        return true;
      },
    },
    {
      async fetchArticle(url) {
        const unavailable = url.endsWith('/b');
        return {
          classification: unavailable ? 'request_failed' : 'non_html',
          articleTextPresent: unavailable ? null : false,
          retrievalMethod: null,
          evidence: [unavailable ? 'timeout' : 'PDF'],
          attempts: { http: {} },
        };
      },
    },
    { summarize: async () => assert.fail('text was unavailable') },
    { embed: async () => assert.fail('text was unavailable') },
    { findNearest: async () => assert.fail('text was unavailable') },
    { match: async () => assert.fail('text was unavailable') },
  );
  await service.runOnce();
  assert.deepEqual(outcomes, [
    ['a', 'skipped', 'non_html: PDF'],
    ['b', 'failed', 'request_failed: timeout'],
  ]);
  await service.beforeApplicationShutdown();
});

test('LLM failure keeps extracted text and marks the article failed', async () => {
  let failure;
  let completed = false;
  const service = new ArticleProcessingService(
    new ConfigService(),
    {
      async claim() {
        return [article('a')];
      },
      async complete() {
        completed = true;
      },
      async finishWithoutText(value, status, reason, extractedText) {
        failure = { id: value.id, status, reason, extractedText };
        return true;
      },
    },
    {
      async fetchArticle() {
        return {
          classification: 'article_text_found',
          articleTextPresent: true,
          retrievalMethod: 'http',
          evidence: [],
          text: 'Extracted article body',
          wordCount: 3,
          attempts: { http: {} },
        };
      },
    },
    {
      async summarize() {
        throw new Error('Model response was invalid');
      },
    },
    { embed: async () => assert.fail('summary was unavailable') },
    { findNearest: async () => assert.fail('summary was unavailable') },
    { match: async () => assert.fail('summary was unavailable') },
  );
  await service.runOnce();
  assert.equal(completed, false);
  assert.deepEqual(failure, {
    id: 'a',
    status: 'failed',
    reason: 'Model response was invalid',
    extractedText: 'Extracted article body',
  });
  await service.beforeApplicationShutdown();
});

test('embedding failure keeps the summary in the failed article', async () => {
  let failure;
  let completed = false;
  const service = new ArticleProcessingService(
    new ConfigService(),
    {
      async claim() {
        return [article('a')];
      },
      async complete() {
        completed = true;
      },
      async finishWithoutText(value, status, reason, extractedText, summaries) {
        failure = {
          id: value.id,
          status,
          reason,
          extractedText,
          summaries,
        };
        return true;
      },
    },
    {
      async fetchArticle() {
        return {
          classification: 'article_text_found',
          articleTextPresent: true,
          retrievalMethod: 'http',
          evidence: [],
          text: 'Extracted article body',
          wordCount: 3,
          attempts: { http: {} },
        };
      },
    },
    {
      summarize: async () => ({
        short: 'Summary',
        standard: 'Generated summary.',
        occurredAt: null,
        newsType: 'current_event',
      }),
    },
    {
      model: 'qwen/qwen3-embedding-8b',
      async embed() {
        throw new Error('Invalid embedding dimensions');
      },
    },
    { findNearest: async () => assert.fail('embedding was unavailable') },
    { match: async () => assert.fail('embedding was unavailable') },
  );
  await service.runOnce();
  assert.equal(completed, false);
  assert.deepEqual(failure, {
    id: 'a',
    status: 'failed',
    reason: 'Invalid embedding dimensions',
    extractedText: 'Extracted article body',
    summaries: {
      summaryStandard: 'Generated summary.',
      summaryShort: 'Summary',
    },
  });
  await service.beforeApplicationShutdown();
});

test('matched candidate is linked while null is treated as a new event', async () => {
  const completed = [];
  const matched = {
    id: 'event-1',
    title: 'Existing event',
    summaryShort: 'Short.',
    summaryStandard: 'Existing event summary.',
    version: 1,
    occurredAt: null,
    similarity: 0.9,
  };
  const matcherInputs = [];
  const service = new ArticleProcessingService(
    new ConfigService({ ARTICLE_WORKER_CONCURRENCY: 2 }),
    {
      async claim() {
        return [article('a'), article('b')];
      },
      async complete(value, output, eventId) {
        completed.push([value.id, eventId]);
        return {
          saved: true,
          eventId: eventId ?? `new-event-${value.id}`,
          eventCreated: eventId === null,
        };
      },
    },
    {
      async fetchArticle() {
        return {
          classification: 'article_text_found',
          articleTextPresent: true,
          retrievalMethod: 'http',
          evidence: [],
          text: 'Article body',
          wordCount: 2,
          attempts: { http: {} },
        };
      },
    },
    {
      summarize: async ({ title }) => ({
        short: title,
        occurredAt: null,
        newsType: 'current_event',
        standard: `Summary for ${title}.`,
      }),
    },
    { model: 'embedding-model', embed: async () => Array(1024).fill(0) },
    { findNearest: async () => [matched] },
    {
      async match(summary, candidates) {
        matcherInputs.push([summary, candidates]);
        return summary === 'Summary for a.' ? 'event-1' : null;
      },
    },
  );
  await service.runOnce();
  assert.deepEqual(completed.sort(), [
    ['a', 'event-1'],
    ['b', null],
  ]);
  assert.equal(matcherInputs.length, 2);
  assert.ok(
    matcherInputs.every(([, candidates]) => candidates[0].id === 'event-1'),
  );
  await service.beforeApplicationShutdown();
});

test('parallel articles recheck events after the preceding creation', async () => {
  let eventExists = false;
  let creations = 0;
  let links = 0;
  const candidate = {
    id: 'created-event',
    title: 'Created event',
    summaryShort: 'Created.',
    summaryStandard: 'Created event.',
    version: 1,
    occurredAt: null,
    similarity: 1,
  };
  const service = new ArticleProcessingService(
    new ConfigService({ ARTICLE_WORKER_CONCURRENCY: 2 }),
    {
      async claim() {
        return [article('a'), article('b')];
      },
      async complete(_article, _output, eventId) {
        if (eventId) links++;
        else {
          creations++;
          eventExists = true;
        }
        return {
          saved: true,
          eventId: eventId ?? 'created-event',
          eventCreated: eventId === null,
        };
      },
    },
    {
      async fetchArticle() {
        return {
          classification: 'article_text_found',
          articleTextPresent: true,
          retrievalMethod: 'http',
          evidence: [],
          text: 'Article body',
          wordCount: 2,
          attempts: { http: {} },
        };
      },
    },
    {
      summarize: async () => ({
        short: 'Created',
        standard: 'Created event.',
        occurredAt: null,
        newsType: 'current_event',
      }),
    },
    { model: 'embedding-model', embed: async () => Array(1024).fill(0) },
    { findNearest: async () => (eventExists ? [candidate] : []) },
    { match: async () => 'created-event' },
  );
  await service.runOnce();
  assert.equal(creations, 1);
  assert.equal(links, 1);
  await service.beforeApplicationShutdown();
});

test('retrospective articles retain summaries without creating events and new disclosures retain their type and date', async () => {
  const skipped = [];
  const completed = [];
  const embedded = [];
  const occurredAt = new Date('2026-10-01T00:00:00Z');
  const service = new ArticleProcessingService(
    new ConfigService(),
    {
      claim: async () => [article('a'), article('b')],
      async finishWithoutText(value, status, reason, text, summaries) {
        skipped.push({ id: value.id, status, reason, text, summaries });
        return true;
      },
      async complete(value, output) {
        completed.push({ id: value.id, ...output });
        return { saved: true, eventId: 'new-event', eventCreated: true };
      },
    },
    {
      fetchArticle: async () => ({
        articleTextPresent: true,
        text: 'Article body',
      }),
    },
    {
      summarize: async ({ title }) =>
        title === 'a'
          ? {
              short: 'Old event',
              standard: 'An old event.',
              occurredAt: new Date('2026-10-01'),
              newsType: 'retrospective',
            }
          : {
              short: 'Investigation reveals new facts',
              standard:
                'A new investigation reveals facts about an older event.',
              occurredAt,
              newsType: 'new_information',
            },
    },
    {
      embed: async (summary) => {
        embedded.push(summary);
        return Array(1024).fill(0);
      },
    },
    { findNearest: async () => [] },
    { match: async () => assert.fail('No candidates') },
  );
  await service.runOnce();
  assert.deepEqual(skipped, [
    {
      id: 'a',
      status: 'skipped',
      reason: 'retrospective_without_recent_development',
      text: 'Article body',
      summaries: {
        summaryShort: 'Old event',
        summaryStandard: 'An old event.',
      },
    },
  ]);
  assert.deepEqual(embedded, [
    'A new investigation reveals facts about an older event.',
  ]);
  assert.equal(completed.length, 1);
  assert.equal(completed[0].id, 'b');
  assert.equal(completed[0].eventTitle, 'b');
  assert.equal(completed[0].newsType, 'new_information');
  assert.equal(completed[0].occurredAt, occurredAt);
  await service.beforeApplicationShutdown();
});

test('publisher date is checked before summarization and passed to storage', async () => {
  const fresh = new Date(Date.now() - 3600000);
  const old = new Date('2020-05-01');
  const today = new Date(new Date().toISOString().slice(0, 10));
  for (const [publication, expected, stale] of [
    [{ date: old, dayOnly: false }, old, true],
    [{ date: old, dayOnly: true }, old, true],
    [{ date: fresh, dayOnly: false }, fresh, false],
    [{ date: today, dayOnly: true }, null, false],
    [undefined, null, false],
  ]) {
    const rss = article('a');
    const inputs = [];
    const saves = [];
    const service = new ArticleProcessingService(
      new ConfigService({ RSS_ARTICLE_MAX_AGE_HOURS: 24 }),
      {
        claim: async () => [rss],
        async finishWithoutText(value, status, reason) {
          saves.push([value.publishedAt, status, reason]);
          return true;
        },
      },
      {
        fetchArticle: async () => ({
          articleTextPresent: true,
          text: 'Body',
          publication,
        }),
      },
      {
        async summarize(input) {
          inputs.push(input.publishedAt);
          return {
            short: 'Short',
            standard: 'Standard',
            newsType: 'retrospective',
            occurredAt: null,
          };
        },
      },
    );
    await service.runOnce();
    await service.beforeApplicationShutdown();
    assert.deepEqual(inputs, stale ? [] : [expected ?? rss.publishedAt]);
    assert.deepEqual(saves, [
      [
        expected ?? rss.publishedAt,
        'skipped',
        stale
          ? 'publication_too_old'
          : 'retrospective_without_recent_development',
      ],
    ]);
  }
});
