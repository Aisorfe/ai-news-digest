require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ConfigService } = require('@nestjs/config');
const { Logger } = require('@nestjs/common');
const {
  ArticleProcessingService,
} = require('../dist/rss-worker/article-processing.service');

Logger.overrideLogger(false);

const article = (id) => ({
  id,
  canonicalUrl: `https://publisher.example/${id}`,
  title: id,
  leaseToken: `2026-11-30 20:00:00.${id === 'a' ? '1' : '2'}+00`,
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
  );
  await service.runOnce();
  assert.deepEqual(outcomes, [
    ['a', 'skipped', 'non_html: PDF'],
    ['b', 'failed', 'request_failed: timeout'],
  ]);
  await service.beforeApplicationShutdown();
});
