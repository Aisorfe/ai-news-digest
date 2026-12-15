require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { ConfigService, ConfigModule } = require('@nestjs/config');
const { Module } = require('@nestjs/common');
const { LlmClient } = require('../dist/llm/llm-client');
const { NestFactory } = require('@nestjs/core');
const {
  ArticleEventSummarizer,
} = require('../dist/rss-worker/article-processing/article-event.summarizer');
const {
  ARTICLE_SUMMARY_SYSTEM_PROMPT,
} = require('../dist/rss-worker/article-processing/article-event.prompt');
const {
  readArticleEventConfig,
} = require('../dist/rss-worker/article-processing/article-event.config');

const config = (extra = {}) =>
  new ConfigService({
    ROUTERAI_API_KEY: 'test-key-not-a-secret',
    ARTICLE_LLM_MAX_CHARS: 1000,
    ...extra,
  });

test('article summarizer requests bounded JSON with short and standard summaries with reasoning disabled', async () => {
  let request;
  const summarizer = new ArticleEventSummarizer(
    config(),
    Object.assign(new LlmClient(), {
      async complete(value) {
        request = value;
        return {
          content: JSON.stringify({
            short: '  Officials announce development.  ',
            standard:
              '  Officials announced a concrete development. It starts next month.  ',
          }),
          finishReason: 'stop',
        };
      },
    }),
  );
  const summary = await summarizer.summarize({
    title: 'Article title',
    publishedAt: new Date('2026-12-01T10:20:30Z'),
    body: 'x'.repeat(1500),
  });
  assert.deepEqual(summary, {
    short: 'Officials announce development.',
    standard:
      'Officials announced a concrete development. It starts next month.',
  });
  assert.equal(request.reasoningEffort, 'none');
  assert.equal(request.responseFormat, 'json_object');
  assert.deepEqual(request.messages[0], {
    role: 'system',
    content: ARTICLE_SUMMARY_SYSTEM_PROMPT,
  });
  const source = JSON.parse(request.messages[1].content);
  assert.equal(source.title, 'Article title');
  assert.equal(source.publicationTimestamp, '2026-12-01T10:20:30.000Z');
  assert.equal(source.articleBody.length, 1000);
});

test('missing publication timestamp is sent as null', async () => {
  let source;
  const summarizer = new ArticleEventSummarizer(
    config(),
    Object.assign(new LlmClient(), {
      async complete(request) {
        source = JSON.parse(request.messages[1].content);
        return {
          content: '{"short":"Summary.","standard":"Standard summary."}',
          finishReason: 'stop',
        };
      },
    }),
  );
  assert.deepEqual(
    await summarizer.summarize({
      title: 'Title',
      publishedAt: null,
      body: 'Body',
    }),
    { short: 'Summary.', standard: 'Standard summary.' },
  );
  assert.equal(source.publicationTimestamp, null);
});

test('article LLM input limit is configurable and RouterAI key is required', () => {
  assert.equal(
    readArticleEventConfig({ ROUTERAI_API_KEY: 'key' }).ARTICLE_LLM_MAX_CHARS,
    100000,
  );
  assert.throws(() => readArticleEventConfig({}), /ROUTERAI_API_KEY/);
  for (const ARTICLE_LLM_MAX_CHARS of [999, 1000001, 1.5, 'broken']) {
    assert.throws(
      () =>
        readArticleEventConfig({
          ROUTERAI_API_KEY: 'key',
          ARTICLE_LLM_MAX_CHARS,
        }),
      /ARTICLE_LLM_MAX_CHARS/,
    );
  }
});

test('Nest creates the summarizer without an explicit LlmClient provider', async () => {
  class TestModule {}
  Module({
    imports: [
      ConfigModule.forRoot({
        ignoreEnvFile: true,
        load: [() => ({ ROUTERAI_API_KEY: 'test-key-not-a-secret' })],
      }),
    ],
    providers: [ArticleEventSummarizer],
  })(TestModule);
  const app = await NestFactory.createApplicationContext(TestModule, {
    logger: false,
    abortOnError: false,
  });
  assert.ok(app.get(ArticleEventSummarizer) instanceof ArticleEventSummarizer);
  await app.close();
});
