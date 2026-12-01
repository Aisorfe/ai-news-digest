require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ConfigService } = require('@nestjs/config');
const {
  RouterAiTopicQueryGenerator,
} = require('../dist/topics/routerai-topic-query.generator');
const {
  DEFAULT_ROUTERAI_MODEL,
  ROUTERAI_CHAT_URL,
  readRouterAiConfig,
} = require('../dist/topics/routerai.config');
const { validateTopicsConfig } = require('../dist/topics/topics.config');
const { validateEnvironment } = require('../dist/config/environment');
const {
  TOPIC_QUERY_SYSTEM_PROMPT,
} = require('../dist/topics/topic-query.prompt');
const { MOCK_TOPIC_PLAN } = require('../dist/topics/topic-query.generator');
const { createTopicsApp, request } = require('./topics.helpers.cjs');

const key = 'test-routerai-key-not-a-real-secret';
const generator = (extra = {}) =>
  new RouterAiTopicQueryGenerator(
    new ConfigService({ ROUTERAI_API_KEY: key, ...extra }),
  );
const completion = (content, extra = {}) =>
  new Response(
    JSON.stringify({
      choices: [
        {
          finish_reason: 'stop',
          message: { content: JSON.stringify(content) },
          ...extra,
        },
      ],
    }),
    { status: 200 },
  );

test('RouterAI configuration requires a key only in routerai mode, validates model and timeout', () => {
  assert.throws(
    () => validateTopicsConfig({ TOPIC_GENERATOR_MODE: 'routerai' }),
    /ROUTERAI_API_KEY/,
  );
  assert.throws(
    () =>
      validateEnvironment({
        DATABASE_URL: 'postgresql://localhost/test',
        TOPIC_GENERATOR_MODE: 'routerai',
      }),
    /ROUTERAI_API_KEY/,
  );
  assert.equal(
    validateTopicsConfig({
      TOPIC_GENERATOR_MODE: 'routerai',
      ROUTERAI_API_KEY: key,
      NODE_ENV: 'production',
    }).TOPIC_GENERATOR_MODE,
    'routerai',
  );
  assert.equal(validateTopicsConfig({}).TOPIC_GENERATOR_MODE, 'disabled');
  assert.equal(readRouterAiConfig({}).model, DEFAULT_ROUTERAI_MODEL);
  for (const ROUTERAI_TIMEOUT_MS of [0, -1, 0.5, 'broken', 300001]) {
    assert.throws(
      () => readRouterAiConfig({ ROUTERAI_TIMEOUT_MS }),
      /ROUTERAI_TIMEOUT_MS/,
    );
  }
  assert.throws(
    () => readRouterAiConfig({ ROUTERAI_MODEL: '' }),
    /ROUTERAI_MODEL/,
  );
  assert.throws(
    () => readRouterAiConfig({ ROUTERAI_API_KEY: 'key\nother' }, true),
    /ROUTERAI_API_KEY/,
  );
});

test('RouterAI sends Bearer auth, configured model, JSON mode and separate user topic', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, options });
    return completion(MOCK_TOPIC_PLAN);
  });
  const text = 'Только важные изменения в антимонопольных делах Apple';
  const result = await generator({
    ROUTERAI_MODEL: 'configured/model',
  }).generate(text);
  assert.deepEqual(result, MOCK_TOPIC_PLAN);
  assert.equal(calls.length, 1);
  const { url, options } = calls[0];
  assert.equal(url, ROUTERAI_CHAT_URL);
  assert.equal(options.method, 'POST');
  assert.equal(options.redirect, 'error');
  assert.equal(options.headers.Authorization, `Bearer ${key}`);
  assert.equal(options.headers['Content-Type'], 'application/json');
  assert.ok(options.signal instanceof AbortSignal);
  const body = JSON.parse(options.body);
  assert.equal(body.model, 'configured/model');
  assert.equal(body.stream, false);
  assert.deepEqual(body.response_format, { type: 'json_object' });
  assert.deepEqual(body.messages, [
    { role: 'system', content: TOPIC_QUERY_SYSTEM_PROMPT },
    { role: 'user', content: JSON.stringify({ topic: text }) },
  ]);
  assert.ok(!options.body.includes(key));
});

test('HTTP errors, broken JSON, refusals and incomplete completions are safe 502 errors with no retries', async (t) => {
  const scenarios = [
    () =>
      new Response(JSON.stringify({ error: `Sensitive detail: ${key}` }), {
        status: 401,
      }),
    () => new Response('rate limited', { status: 429 }),
    () => new Response('provider failed', { status: 500 }),
    () => new Response('not JSON', { status: 200 }),
    () => new Response(JSON.stringify({ error: 'Failed' }), { status: 200 }),
    () => new Response(JSON.stringify({ choices: [] }), { status: 200 }),
    () => completion(MOCK_TOPIC_PLAN, { finish_reason: 'length' }),
    () => completion(MOCK_TOPIC_PLAN, { finish_reason: 'content_filter' }),
    () =>
      completion(MOCK_TOPIC_PLAN, {
        message: { content: null, refusal: 'Cannot comply' },
      }),
    () =>
      completion(MOCK_TOPIC_PLAN, { message: { content: '```json\n{}\n```' } }),
    () => {
      throw new Error(`Network failed with ${key}`);
    },
  ];
  let scenario;
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return scenario();
  });
  for (scenario of scenarios) {
    const before = calls;
    await assert.rejects(generator().generate('Topic'), (error) => {
      assert.equal(error.getStatus(), 502);
      assert.ok(!JSON.stringify(error.getResponse()).includes(key));
      assert.ok(!error.message.includes(key));
      return true;
    });
    assert.equal(calls, before + 1);
  }
});

test('timeout aborts the provider request and returns 504', async (t) => {
  let aborted = false;
  t.mock.method(
    globalThis,
    'fetch',
    (_url, { signal }) =>
      new Promise((_resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('Test provider was not aborted')),
          1000,
        );
        const abort = () => {
          aborted = true;
          clearTimeout(timer);
          reject(signal.reason);
        };
        if (signal.aborted) abort();
        else signal.addEventListener('abort', abort, { once: true });
      }),
  );
  await assert.rejects(
    generator({ ROUTERAI_TIMEOUT_MS: 10 }).generate('Topic'),
    (error) => error.getStatus() === 504,
  );
  assert.equal(aborted, true);
});

test('RouterAI output passes through HTTP domain validation before persistence', async (t) => {
  let writes = 0;
  let providerCalls = 0;
  let result = {};
  let timeout = false;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    providerCalls++;
    if (timeout) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 100);
        options.signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
      throw options.signal.reason;
    }
    return completion(result);
  });
  const repository = {
    async findUser() {
      return { id: 'current-user' };
    },
    async findExisting() {
      return undefined;
    },
    async create(_userId, text, plan) {
      writes++;
      assert.equal(plan.queries.length, 12);
      assert.equal(plan.queries.filter((q) => q.priority === 'core').length, 3);
      return {
        created: true,
        topic: { id: 'new-topic', text, createdAt: new Date('2026-01-01') },
      };
    },
  };
  const app = await createTopicsApp(
    repository,
    generator({ ROUTERAI_TIMEOUT_MS: 20 }),
  );
  t.after(() => app.close());
  const send = () =>
    request(
      app,
      'POST',
      '/users/me/topics',
      { text: 'Crime news in Utah' },
      { authorization: 'Bearer local-alice' },
    );
  assert.equal((await send()).status, 502);
  assert.equal(writes, 0);
  result = structuredClone(MOCK_TOPIC_PLAN);
  result.queries[3].text = 'UTAH CRIME NEWS';
  assert.equal((await send()).status, 502);
  assert.equal(writes, 0);
  result = MOCK_TOPIC_PLAN;
  const response = await send();
  assert.equal(response.status, 201);
  assert.equal(writes, 1);
  timeout = true;
  assert.equal((await send()).status, 504);
  assert.equal(writes, 1);
  assert.equal(providerCalls, 4);
});
