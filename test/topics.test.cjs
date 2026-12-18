require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { parseCreateTopic } = require('../dist/topics/create-topic.dto');
const {
  validateTopicPlan,
  normalizeQuery,
} = require('../dist/topics/topic-plan');
const { validateTopicsConfig } = require('../dist/topics/topics.config');
const {
  MOCK_TOPIC_PLAN,
  MOCK_TOPIC_TEXT,
  MockTopicQueryGenerator,
  UnconfiguredTopicQueryGenerator,
} = require('../dist/topics/topic-query.generator');
const { createTopicsApp, request } = require('./topics.helpers.cjs');
const alice = { authorization: 'Bearer local-alice' };
const bob = { authorization: 'Bearer local-bob' };

function repositoryDouble() {
  const profiles = new Map([
    ['alice', randomUUID()],
    ['bob', randomUUID()],
  ]);
  const rows = new Map();
  const calls = [];
  return {
    profiles,
    rows,
    calls,
    async findUser(identity) {
      calls.push('findUser');
      const id =
        identity.iss === 'local-dev' ? profiles.get(identity.sub) : undefined;
      return id ? { id } : undefined;
    },
    async findExisting(userId, text) {
      return rows.get(JSON.stringify([userId, text]));
    },
    async create(
      userId,
      text,
      plan,
      source,
      params,
      minArticleScore = 6,
      notificationsEnabled = false,
    ) {
      calls.push({ userId, text, plan, source, params });
      const topic = {
        id: randomUUID(),
        text,
        minArticleScore,
        notificationsEnabled,
        createdAt: new Date('2026-01-01T00:00:00Z'),
      };
      rows.set(JSON.stringify([userId, text]), topic);
      return { topic, created: true };
    },
  };
}

test('topic DTO trims text and rejects empty, non-string or additional fields', () => {
  assert.deepEqual(parseCreateTopic({ text: '  Crime news in Utah\n' }), {
    text: MOCK_TOPIC_TEXT,
  });
  for (const value of [
    undefined,
    null,
    {},
    [],
    'topic',
    { text: '' },
    { text: ' \t\n' },
    { text: 7 },
    { text: MOCK_TOPIC_TEXT, userId: 'forged' },
    { text: MOCK_TOPIC_TEXT, notificationsEnabled: 'true' },
    ...[0, 11, 6.5, '6', null].map((minArticleScore) => ({
      text: MOCK_TOPIC_TEXT,
      minArticleScore,
    })),
  ]) {
    assert.throws(
      () => parseCreateTopic(value),
      (error) => error.getStatus() === 400,
    );
  }
});

test('generator output validates counts, criteria, Latin script and normalized uniqueness', () => {
  const plan = validateTopicPlan(MOCK_TOPIC_PLAN);
  assert.equal(plan.queries.length, 5);
  assert.deepEqual(
    plan.matchCriteria.significance,
    MOCK_TOPIC_PLAN.matchCriteria.significance,
  );
  assert.equal(normalizeQuery('  ＵＴＡＨ\t Crime  '), 'utah crime');
  const mutations = [
    (p) => {
      p.queries = p.queries.slice(0, 4);
    },
    (p) => {
      p.queries.push({
        text: 'Utah police reports',
      });
    },
    (p) => {
      p.queries[2].text = '  UTAH\tCRIME NEWS ';
    },
    (p) => {
      p.queries[2].text = 'Ｕｔａｈ crime news';
    },
    (p) => {
      p.queries[2].text = 'новости Юты';
    },
    (p) => {
      p.queries[2].text = '';
    },
    (p) => {
      p.matchCriteria = null;
    },
    (p) => {
      p.matchCriteria.required = 'Utah';
    },
    (p) => {
      p.matchCriteria.exclude = [1];
    },
    (p) => {
      delete p.matchCriteria.significance;
    },
    (p) => {
      p.matchCriteria.significance = 'Major developments';
    },
    (p) => {
      p.matchCriteria.significance = [' '];
    },
    (p) => {
      delete p.matchCriteria.description;
    },
  ];
  for (const mutate of mutations) {
    const input = structuredClone(MOCK_TOPIC_PLAN);
    mutate(input);
    assert.throws(
      () => validateTopicPlan(input),
      (error) => error.getStatus() === 502,
    );
  }
});

test('mock generator is explicit, dev/test only; source params must be an object', async () => {
  assert.equal(validateTopicsConfig({}).TOPIC_GENERATOR_MODE, 'disabled');
  for (const NODE_ENV of [undefined, 'production', 'staging']) {
    assert.throws(() =>
      validateTopicsConfig({ TOPIC_GENERATOR_MODE: 'mock', NODE_ENV }),
    );
  }
  for (const SEARCH_SOURCE_PARAMS of ['[]', 'null', 'broken']) {
    assert.throws(() => validateTopicsConfig({ SEARCH_SOURCE_PARAMS }));
  }
  await assert.rejects(
    new UnconfiguredTopicQueryGenerator().generate(MOCK_TOPIC_TEXT),
    (error) => error.getStatus() === 503,
  );
  await assert.rejects(
    new MockTopicQueryGenerator().generate('Other interest'),
    (error) => error.getStatus() === 422,
  );
});

test('HTTP creates trimmed topic with 201, repeats with 200, and scopes it to authenticated user', async (t) => {
  const repository = repositoryDouble();
  let generations = 0;
  const app = await createTopicsApp(repository, {
    async generate() {
      generations++;
      return structuredClone(MOCK_TOPIC_PLAN);
    },
  });
  t.after(() => app.close());
  const created = await request(
    app,
    'POST',
    '/users/me/topics?sub=bob',
    { text: `  ${MOCK_TOPIC_TEXT}  ` },
    alice,
  );
  assert.equal(created.status, 201);
  assert.deepEqual(
    Object.keys(created.body).sort(),
    [
      'id',
      'text',
      'createdAt',
      'minArticleScore',
      'notificationsEnabled',
    ].sort(),
  );
  assert.equal(created.body.text, MOCK_TOPIC_TEXT);
  assert.equal(created.body.notificationsEnabled, false);
  const again = await request(
    app,
    'POST',
    '/users/me/topics',
    { text: MOCK_TOPIC_TEXT },
    alice,
  );
  assert.equal(again.status, 200);
  assert.deepEqual(again.body, created.body);
  assert.equal(generations, 1);
  const other = await request(
    app,
    'POST',
    '/users/me/topics',
    { text: MOCK_TOPIC_TEXT, minArticleScore: 9, notificationsEnabled: true },
    bob,
  );
  assert.equal(other.status, 201);
  assert.equal(other.body.minArticleScore, 9);
  assert.equal(other.body.notificationsEnabled, true);
  assert.notEqual(other.body.id, created.body.id);
  const saved = repository.calls.filter((c) => typeof c === 'object');
  assert.equal(saved[0].userId, repository.profiles.get('alice'));
  assert.equal(saved[1].userId, repository.profiles.get('bob'));
  assert.equal(saved[0].source, 'google_news_rss');
  assert.deepEqual(saved[0].params, {});
});

test('HTTP requires auth, existing profile and valid DTO before generation or writes', async (t) => {
  const repository = repositoryDouble();
  let generations = 0;
  const app = await createTopicsApp(repository, {
    async generate() {
      generations++;
      return MOCK_TOPIC_PLAN;
    },
  });
  t.after(() => app.close());
  for (const headers of [{}, { authorization: 'Bearer invalid' }]) {
    assert.equal(
      (
        await request(
          app,
          'POST',
          '/users/me/topics',
          { text: MOCK_TOPIC_TEXT },
          headers,
        )
      ).status,
      401,
    );
  }
  assert.equal(repository.calls.length, 0);
  for (const body of [
    { text: '  ' },
    {},
    { text: MOCK_TOPIC_TEXT, userId: 'bob' },
  ]) {
    assert.equal(
      (await request(app, 'POST', '/users/me/topics', body, alice)).status,
      400,
    );
  }
  repository.profiles.delete('alice');
  assert.equal(
    (
      await request(
        app,
        'POST',
        '/users/me/topics',
        { text: MOCK_TOPIC_TEXT },
        alice,
      )
    ).status,
    404,
  );
  assert.equal(generations, 0);
  assert.equal(repository.rows.size, 0);
});

test('generation failure or invalid plan returns 502 without saving', async (t) => {
  const repository = repositoryDouble();
  let fail = true;
  const app = await createTopicsApp(repository, {
    async generate() {
      if (fail) throw new Error('Provider unavailable');
      return {};
    },
  });
  t.after(() => app.close());
  for (const mode of [true, false]) {
    fail = mode;
    assert.equal(
      (
        await request(
          app,
          'POST',
          '/users/me/topics',
          { text: MOCK_TOPIC_TEXT },
          alice,
        )
      ).status,
      502,
    );
  }
  assert.equal(repository.calls.filter((c) => typeof c === 'object').length, 0);
  assert.equal(repository.rows.size, 0);
});

test('persistence error is not reported as successful creation', async (t) => {
  const repository = repositoryDouble();
  repository.create = async () => {
    throw new Error('Database failure');
  };
  const app = await createTopicsApp(repository);
  t.after(() => app.close());
  assert.equal(
    (
      await request(
        app,
        'POST',
        '/users/me/topics',
        { text: MOCK_TOPIC_TEXT },
        alice,
      )
    ).status,
    500,
  );
  assert.equal(repository.rows.size, 0);
});
