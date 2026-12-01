const test = require('node:test');
const assert = require('node:assert/strict');
const {
  OpenAiCompatibleLlmClient,
} = require('../dist/llm/openai-compatible-llm.client');
const { LlmClientError } = require('../dist/llm/llm.errors');

const completion = (content, extra = {}) =>
  new Response(
    JSON.stringify({
      model: 'returned/model',
      usage: { prompt_tokens: 4, completion_tokens: 2 },
      choices: [
        {
          finish_reason: 'stop',
          message: { content },
        },
      ],
      ...extra,
    }),
  );

const client = (fetchImpl, extra = {}) =>
  new OpenAiCompatibleLlmClient({
    endpoint: 'https://llm.example/v1/chat/completions',
    apiKey: 'test-key-not-a-secret',
    defaultModel: 'default/model',
    timeoutMs: 1000,
    fetchImpl,
    ...extra,
  });

test('generic LLM client maps chat options and returns normalized completion metadata', async () => {
  let call;
  const llm = client(async (url, options) => {
    call = { url, options };
    return completion('Hello');
  });
  const result = await llm.complete({
    model: 'custom/model',
    temperature: 0.3,
    maxTokens: 123,
    messages: [{ role: 'user', content: 'Say hello' }],
  });
  assert.deepEqual(result, {
    content: 'Hello',
    finishReason: 'stop',
    model: 'returned/model',
    usage: { prompt_tokens: 4, completion_tokens: 2 },
  });
  assert.equal(call.url, 'https://llm.example/v1/chat/completions');
  assert.equal(call.options.redirect, 'error');
  assert.equal(
    call.options.headers.Authorization,
    'Bearer test-key-not-a-secret',
  );
  assert.deepEqual(JSON.parse(call.options.body), {
    model: 'custom/model',
    messages: [{ role: 'user', content: 'Say hello' }],
    stream: false,
    temperature: 0.3,
    max_tokens: 123,
  });
});

test('completeJson enables JSON mode and parses typed provider content', async () => {
  let body;
  const llm = client(async (_url, options) => {
    body = JSON.parse(options.body);
    return completion('{"answer":42}');
  });
  assert.deepEqual(
    await llm.completeJson({
      messages: [{ role: 'system', content: 'Return JSON' }],
      reasoningEffort: 'none',
    }),
    { answer: 42 },
  );
  assert.equal(body.model, 'default/model');
  assert.deepEqual(body.response_format, { type: 'json_object' });
  assert.equal(body.reasoning_effort, 'none');

  await assert.rejects(
    client(async () => completion('not-json')).completeJson({
      messages: [{ role: 'user', content: 'JSON' }],
    }),
    (error) => error instanceof LlmClientError && error.code === 'invalid_json',
  );
});

test('provider failures have stable codes and never expose response bodies', async () => {
  const secret = 'sensitive-provider-body';
  await assert.rejects(
    client(async () => new Response(secret, { status: 429 })).complete({
      messages: [{ role: 'user', content: 'Hello' }],
    }),
    (error) => {
      assert.equal(error.code, 'http');
      assert.equal(error.status, 429);
      assert.ok(!error.message.includes(secret));
      return true;
    },
  );
  await assert.rejects(
    client(async () => {
      throw new Error(secret);
    }).complete({ messages: [{ role: 'user', content: 'Hello' }] }),
    (error) => error.code === 'network' && !error.message.includes(secret),
  );
  await assert.rejects(
    client(async () =>
      completion('ignored', {
        choices: [
          {
            finish_reason: 'stop',
            message: { content: null, refusal: secret },
          },
        ],
      }),
    ).complete({ messages: [{ role: 'user', content: 'Hello' }] }),
    (error) => error.code === 'refusal' && !error.message.includes(secret),
  );
});

test('timeout and caller cancellation are distinguished', async () => {
  const waitForAbort = (_url, { signal }) =>
    new Promise((_resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('Request was not aborted')),
        1000,
      );
      const abort = () => {
        clearTimeout(timer);
        reject(signal.reason);
      };
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    });
  await assert.rejects(
    client(waitForAbort, { timeoutMs: 5 }).complete({
      messages: [{ role: 'user', content: 'Hello' }],
    }),
    (error) => error.code === 'timeout',
  );
  const controller = new AbortController();
  const request = client(waitForAbort).complete({
    messages: [{ role: 'user', content: 'Hello' }],
    signal: controller.signal,
  });
  controller.abort();
  await assert.rejects(request, (error) => error.code === 'aborted');
});

test('constructor and request validation fail before making a provider call', async () => {
  assert.throws(
    () => client(async () => completion(''), { endpoint: 'file:///tmp/llm' }),
    /endpoint/,
  );
  assert.throws(
    () => client(async () => completion(''), { apiKey: 'bad\nkey' }),
    /apiKey/,
  );
  let calls = 0;
  const llm = client(async () => {
    calls++;
    return completion('ignored');
  });
  await assert.rejects(llm.complete({ messages: [] }), /messages/);
  await assert.rejects(
    llm.complete({
      temperature: 3,
      messages: [{ role: 'user', content: 'Hello' }],
    }),
    /temperature/,
  );
  assert.equal(calls, 0);
});
