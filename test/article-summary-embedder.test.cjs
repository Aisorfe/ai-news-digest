require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { ConfigService, ConfigModule } = require('@nestjs/config');
const { Module } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const {
  ArticleSummaryEmbedder,
  ARTICLE_EMBEDDING_DIMENSIONS,
} = require('../dist/rss-worker/article-processing/article-summary.embedder');

const config = (extra = {}) =>
  new ConfigService({ ROUTERAI_API_KEY: 'test-key-not-a-secret', ...extra });

test('article embedder uses Qwen with exactly 1024 dimensions', async () => {
  let request;
  const expected = Array(1024).fill(0.25);
  const embedder = new ArticleSummaryEmbedder(config(), {
    async embed(value) {
      request = value;
      return expected;
    },
  });
  assert.equal(ARTICLE_EMBEDDING_DIMENSIONS, 1024);
  assert.equal(embedder.model, 'qwen/qwen3-embedding-8b');
  assert.strictEqual(await embedder.embed('Event summary.'), expected);
  assert.deepEqual(request, {
    input: 'Event summary.',
    model: 'qwen/qwen3-embedding-8b',
    dimensions: 1024,
  });
});

test('embedding model can be configured and Nest resolves the optional client', async () => {
  const custom = new ArticleSummaryEmbedder(
    config({ ROUTERAI_EMBEDDING_MODEL: 'custom/embedding-model' }),
    { embed: async () => Array(1024).fill(0) },
  );
  assert.equal(custom.model, 'custom/embedding-model');

  class TestModule {}
  Module({
    imports: [
      ConfigModule.forRoot({
        ignoreEnvFile: true,
        load: [() => ({ ROUTERAI_API_KEY: 'test-key-not-a-secret' })],
      }),
    ],
    providers: [ArticleSummaryEmbedder],
  })(TestModule);
  const app = await NestFactory.createApplicationContext(TestModule, {
    logger: false,
    abortOnError: false,
  });
  assert.ok(app.get(ArticleSummaryEmbedder) instanceof ArticleSummaryEmbedder);
  await app.close();
});
