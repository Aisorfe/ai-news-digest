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
            occurredOn: '2026-12-01',
            newsType: 'current_event',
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
    occurredAt: new Date('2026-12-01T00:00:00Z'),
    newsType: 'current_event',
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
  assert.equal(source.freshnessWindowHours, 24);
});

test('missing publication timestamp is sent as null', async () => {
  let source;
  const summarizer = new ArticleEventSummarizer(
    config(),
    Object.assign(new LlmClient(), {
      async complete(request) {
        source = JSON.parse(request.messages[1].content);
        return {
          content:
            '{"short":"Summary.","standard":"Standard summary.","occurredOn":null,"newsType":"current_event"}',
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
    {
      short: 'Summary.',
      standard: 'Standard summary.',
      occurredAt: null,
      newsType: 'current_event',
    },
  );
  assert.equal(source.publicationTimestamp, null);
});

test('summarizer filters stale occurrences and preserves recent disclosures about older events', async () => {
  const publishedAt = new Date('2026-12-18T12:00:00Z');
  let response = {
    short: 'Strike kills 72',
    standard: 'A strike on November 2 killed 72.',
    occurredOn: '2026-11-02',
    newsType: 'current_event',
  };
  const summarizer = new ArticleEventSummarizer(config(), {
    completeJson: async () => response,
  });
  const summarize = () =>
    summarizer.summarize({ title: 'Strike', publishedAt, body: 'Article' });
  assert.equal((await summarize()).newsType, 'retrospective');
  response = {
    short: 'AP reveals November strike toll',
    standard:
      'An AP investigation revealed 72 people died in a November 2 strike.',
    occurredOn: '2026-11-02',
    newsType: 'new_information',
  };
  assert.deepEqual(await summarize(), {
    short: response.short,
    standard: response.standard,
    occurredAt: new Date('2026-11-02T00:00:00Z'),
    newsType: 'new_information',
  });
  response = {
    ...response,
    occurredOn: '2026-12-17',
    newsType: 'current_event',
  };
  assert.equal((await summarize()).newsType, 'current_event');
  for (const occurredOn of ['2026-02-30', '2026-12', undefined]) {
    response = { ...response, occurredOn };
    await assert.rejects(summarize, /Invalid occurrence date/);
  }
  response = { ...response, occurredOn: null, newsType: 'unknown' };
  await assert.rejects(summarize, /news type/);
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
