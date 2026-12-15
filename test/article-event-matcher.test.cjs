require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { ConfigService, ConfigModule } = require('@nestjs/config');
const { Module } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const {
  ArticleEventMatcher,
} = require('../dist/rss-worker/article-processing/article-event.matcher');
const {
  ARTICLE_EVENT_MATCHER_SYSTEM_PROMPT,
} = require('../dist/rss-worker/article-processing/article-event-matcher.prompt');

const candidates = [
  { id: 'event-1', summaryStandard: 'Officials approved the measure.' },
  { id: 'event-2', summaryStandard: 'Officials rejected the measure.' },
];

test('event matcher sends article summary and candidate standard summaries', async () => {
  let request;
  const matcher = new ArticleEventMatcher(new ConfigService(), {
    async complete(value) {
      request = value;
      return { content: '  event-1\n', finishReason: 'stop' };
    },
  });
  assert.equal(
    await matcher.match('The measure was approved.', candidates),
    'event-1',
  );
  assert.equal(request.temperature, 0);
  assert.equal(request.reasoningEffort, undefined);
  assert.deepEqual(request.messages[0], {
    role: 'system',
    content: ARTICLE_EVENT_MATCHER_SYSTEM_PROMPT,
  });
  assert.deepEqual(JSON.parse(request.messages[1].content), {
    article: { summary_standard: 'The measure was approved.' },
    events: [
      {
        id: 'event-1',
        standard_summary: 'Officials approved the measure.',
      },
      {
        id: 'event-2',
        standard_summary: 'Officials rejected the measure.',
      },
    ],
  });
});

test('event matcher skips LLM without candidates and accepts null', async () => {
  let calls = 0;
  const matcher = new ArticleEventMatcher(new ConfigService(), {
    async complete() {
      calls++;
      return { content: 'null', finishReason: 'stop' };
    },
  });
  assert.equal(await matcher.match('A new event.', []), null);
  assert.equal(await matcher.match('An unrelated event.', candidates), null);
  assert.equal(calls, 1);
});

test('event matcher rejects ids outside the supplied candidate set', async () => {
  const matcher = new ArticleEventMatcher(new ConfigService(), {
    async complete() {
      return { content: 'invented-event', finishReason: 'stop' };
    },
  });
  await assert.rejects(
    matcher.match('Summary.', candidates),
    /outside the candidate set/,
  );
});

test('Nest creates the matcher without an explicit LlmClient provider', async () => {
  class TestModule {}
  Module({
    imports: [
      ConfigModule.forRoot({
        ignoreEnvFile: true,
        load: [() => ({ ROUTERAI_API_KEY: 'test-key-not-a-secret' })],
      }),
    ],
    providers: [ArticleEventMatcher],
  })(TestModule);
  const app = await NestFactory.createApplicationContext(TestModule, {
    logger: false,
    abortOnError: false,
  });
  assert.ok(app.get(ArticleEventMatcher) instanceof ArticleEventMatcher);
  await app.close();
});
