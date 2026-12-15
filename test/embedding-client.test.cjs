const test = require('node:test');
const assert = require('node:assert/strict');
const {
  OpenAiCompatibleEmbeddingClient,
} = require('../dist/llm/openai-compatible-embedding.client');
const { LlmClientError } = require('../dist/llm/llm.errors');

const client = (fetchImpl, extra = {}) =>
  new OpenAiCompatibleEmbeddingClient({
    endpoint: 'https://router.example/v1/embeddings',
    apiKey: 'test-key-not-a-secret',
    defaultModel: 'default/embedding-model',
    timeoutMs: 1000,
    fetchImpl,
    ...extra,
  });

test('embedding client sends OpenAI-compatible dimensions and returns floats', async () => {
  let call;
  let metadata;
  const expected = Array.from({ length: 1024 }, (_, index) => index / 1024);
  const embedding = await client(async (url, options) => {
    call = { url, options };
    return new Response(
      JSON.stringify({
        data: [{ index: 0, embedding: expected }],
        usage: { prompt_tokens: 4, total_tokens: 4 },
      }),
    );
  }).embed(
    {
      input: 'Article summary',
      model: 'qwen/qwen3-embedding-8b',
      dimensions: 1024,
    },
    (result) => {
      metadata = result;
    },
  );
  assert.deepEqual(embedding, expected);
  assert.deepEqual(metadata, {
    model: 'qwen/qwen3-embedding-8b',
    usage: { prompt_tokens: 4, total_tokens: 4 },
  });
  assert.equal(call.url, 'https://router.example/v1/embeddings');
  assert.equal(call.options.redirect, 'error');
  assert.equal(
    call.options.headers.Authorization,
    'Bearer test-key-not-a-secret',
  );
  assert.deepEqual(JSON.parse(call.options.body), {
    model: 'qwen/qwen3-embedding-8b',
    input: 'Article summary',
    encoding_format: 'float',
    dimensions: 1024,
  });
});

test('embedding client rejects wrong dimensions and invalid numbers', async () => {
  for (const embedding of [Array(4096).fill(0), [0, 'bad'], [0, null]]) {
    await assert.rejects(
      client(
        async () => new Response(JSON.stringify({ data: [{ embedding }] })),
      ).embed({ input: 'Summary', dimensions: 1024 }),
      (error) =>
        error instanceof LlmClientError && error.code === 'invalid_response',
    );
  }
});

test('embedding provider failures are safe and expose stable error metadata', async () => {
  const secret = 'sensitive-provider-body';
  await assert.rejects(
    client(async () => new Response(secret, { status: 400 })).embed({
      input: 'Summary',
      dimensions: 1024,
    }),
    (error) => {
      assert.equal(error.code, 'http');
      assert.equal(error.status, 400);
      assert.ok(!error.message.includes(secret));
      return true;
    },
  );
});
