require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { ConfigService } = require('@nestjs/config');
const { ConfigModule } = require('@nestjs/config');
const { Module } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const {
  ArticleEventExtractor,
  parseEventCandidates,
} = require('../dist/rss-worker/article-event.extractor');
const {
  ARTICLE_EVENT_SYSTEM_PROMPT,
} = require('../dist/rss-worker/article-event.prompt');
const {
  readArticleEventConfig,
} = require('../dist/rss-worker/article-event.config');

const config = (extra = {}) =>
  new ConfigService({
    ROUTERAI_API_KEY: 'test-key-not-a-secret',
    ARTICLE_LLM_MAX_CHARS: 1000,
    ...extra,
  });

test('article event extractor sends bounded source data with reasoning disabled', async () => {
  let request;
  const candidates = Array.from({ length: 20 }, (_, index) => ({
    eventText: `Event ${index} happened.`,
    evidence: [`Evidence ${index}`],
  }));
  const extractor = new ArticleEventExtractor(config(), {
    async completeJson(value) {
      request = value;
      return { eventCandidates: candidates };
    },
  });
  const result = await extractor.extract({
    title: 'Article title',
    publishedAt: new Date('2026-12-01T10:20:30Z'),
    body: 'x'.repeat(1500),
  });
  assert.equal(result.length, 20);
  assert.equal(request.reasoningEffort, 'none');
  assert.deepEqual(request.messages[0], {
    role: 'system',
    content: ARTICLE_EVENT_SYSTEM_PROMPT,
  });
  const source = JSON.parse(request.messages[1].content);
  assert.equal(source.title, 'Article title');
  assert.equal(source.publicationTimestamp, '2026-12-01T10:20:30.000Z');
  assert.equal(source.articleBody.length, 1000);
});

test('missing publication timestamp is sent as null', async () => {
  let source;
  const extractor = new ArticleEventExtractor(config(), {
    async completeJson(request) {
      source = JSON.parse(request.messages[1].content);
      return { eventCandidates: [] };
    },
  });
  assert.deepEqual(
    await extractor.extract({
      title: 'Title',
      publishedAt: null,
      body: 'Body',
    }),
    [],
  );
  assert.equal(source.publicationTimestamp, null);
});

test('event candidate validation enforces shape but not evidence substring or count', () => {
  assert.deepEqual(
    parseEventCandidates({
      eventCandidates: [
        {
          eventText: '  A reported event. ',
          evidence: ['  Not checked against the source. '],
        },
      ],
    }),
    [
      {
        eventText: 'A reported event.',
        evidence: ['Not checked against the source.'],
      },
    ],
  );
  for (const invalid of [
    {},
    { eventCandidates: null },
    { eventCandidates: [{ eventText: '', evidence: ['x'] }] },
    { eventCandidates: [{ eventText: 'x', evidence: [] }] },
    { eventCandidates: [{ eventText: 'x', evidence: ['a', 'b', 'c'] }] },
    { eventCandidates: [{ eventText: 'x', evidence: ['a'], extra: true }] },
  ]) {
    assert.throws(() => parseEventCandidates(invalid), /invalid shape/);
  }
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

test('Nest creates the extractor without an explicit LlmClient provider', async () => {
  class TestModule {}
  Module({
    imports: [
      ConfigModule.forRoot({
        ignoreEnvFile: true,
        load: [() => ({ ROUTERAI_API_KEY: 'test-key-not-a-secret' })],
      }),
    ],
    providers: [ArticleEventExtractor],
  })(TestModule);
  const app = await NestFactory.createApplicationContext(TestModule, {
    logger: false,
    abortOnError: false,
  });
  assert.ok(app.get(ArticleEventExtractor) instanceof ArticleEventExtractor);
  await app.close();
});
