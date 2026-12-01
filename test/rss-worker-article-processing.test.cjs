require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ConfigService } = require('@nestjs/config');
const { Logger } = require('@nestjs/common');
const {
  ArticleProcessingService,
} = require('../dist/rss-worker/article-processing.service');
const {
  ArticleProcessingRepository,
} = require('../dist/rss-worker/article-processing.repository');

Logger.overrideLogger(false);

const article = (id) => ({
  id,
  canonicalUrl: `https://publisher.example/${id}`,
  title: id,
  publishedAt: new Date('2026-11-30T20:00:00Z'),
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

test('article cycle claims at most the configured concurrency and processes in parallel', async () => {
  let active = 0;
  let maximum = 0;
  const completed = [];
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
    async complete(value, output) {
      completed.push([value.id, output.extractedText]);
      return true;
    },
  };
  const service = new ArticleProcessingService(
    new ConfigService({ ARTICLE_WORKER_CONCURRENCY: 2 }),
    repository,
    resolver,
    {
      async extract(input) {
        assert.equal(input.body, 'Article body');
        return [{ eventText: 'An event happened.', evidence: ['Article'] }];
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
    ['a', 'Article body'],
    ['b', 'Article body'],
  ]);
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
    { extract: async () => assert.fail('nothing was extracted') },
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
    { extract: async () => assert.fail('text was unavailable') },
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
      async extract() {
        throw new Error('Model response was invalid');
      },
    },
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
