require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DevAuthGuard } = require('../dist/auth/dev-auth.guard');
const { validateEnvironment } = require('../dist/config/environment');
const {
  repositoryDouble,
  createMockApp,
  request,
} = require('./users.helpers.cjs');

const base = { DATABASE_URL: 'postgresql://localhost/test' };
test('mock is allowed only explicitly in development or test', () => {
  for (const NODE_ENV of ['development', 'test']) {
    assert.equal(
      validateEnvironment({ ...base, NODE_ENV, AUTH_MODE: 'mock' }).AUTH_MODE,
      'mock',
    );
  }
  for (const NODE_ENV of [
    undefined,
    '',
    'production',
    'staging',
    'Development',
  ]) {
    assert.throws(
      () => validateEnvironment({ ...base, NODE_ENV, AUTH_MODE: 'mock' }),
      /AUTH_MODE=mock/,
    );
    assert.throws(
      () =>
        new DevAuthGuard({
          get: (key) => (key === 'AUTH_MODE' ? 'mock' : NODE_ENV),
        }),
      /AUTH_MODE=mock/,
    );
  }
  assert.equal(validateEnvironment(base).AUTH_MODE, 'disabled');
  assert.throws(
    () => validateEnvironment({ ...base, AUTH_MODE: 'unknown' }),
    /AUTH_MODE/,
  );
});

test('actual auth module rejects startup when mock is set in production', async () => {
  await assert.rejects(
    () =>
      createMockApp(repositoryDouble(), {
        NODE_ENV: 'production',
        AUTH_MODE: 'mock',
      }),
    /AUTH_MODE=mock/,
  );
});

test('mock HTTP tokens resolve server-defined Alice/Bob profiles', async (t) => {
  const repository = repositoryDouble();
  const app = await createMockApp(repository);
  t.after(() => app.close());
  const aliceHeaders = { authorization: 'Bearer local-alice' };
  const bobHeaders = { authorization: 'Bearer local-bob' };
  const first = await request(
    app,
    'POST',
    '/users/me?sub=bob',
    { iss: 'forged', sub: 'bob' },
    aliceHeaders,
  );
  assert.equal(first.status, 200);
  assert.equal(first.body.summaryLength, 'standard');
  assert.deepEqual(repository.calls[0].identity, {
    iss: 'local-dev',
    sub: 'alice',
    email: undefined,
  });
  const again = await request(
    app,
    'POST',
    '/users/me',
    undefined,
    aliceHeaders,
  );
  assert.equal(again.body.id, first.body.id);
  const patch = await request(
    app,
    'PATCH',
    '/users/me',
    { summaryLength: 'short' },
    aliceHeaders,
  );
  assert.equal(patch.status, 200);
  assert.equal(patch.body.summaryLength, 'short');
  const alice = await request(app, 'GET', '/users/me', undefined, aliceHeaders);
  assert.equal(alice.body.summaryLength, 'short');
  const bob = await request(app, 'POST', '/users/me', undefined, bobHeaders);
  assert.notEqual(bob.body.id, first.body.id);
  assert.equal(bob.body.summaryLength, 'standard');
  assert.equal(repository.calls.at(-1).identity.sub, 'bob');
  for (const authorization of [
    undefined,
    '',
    'Bearer unknown',
    'Bearer local-ALICE',
    'Basic local-alice',
    'Bearer local-alice extra',
  ]) {
    const count = repository.calls.length;
    for (const method of ['GET', 'POST', 'PATCH']) {
      const result = await request(
        app,
        method,
        '/users/me',
        method === 'PATCH' ? { summaryLength: 'short' } : undefined,
        authorization ? { authorization } : {},
      );
      assert.equal(result.status, 401);
    }
    assert.equal(repository.calls.length, count);
  }
});

test('test environment without explicit mock remains locked', async (t) => {
  const repository = repositoryDouble();
  const app = await createMockApp(repository, { NODE_ENV: 'test' });
  t.after(() => app.close());
  const result = await request(app, 'POST', '/users/me', undefined, {
    authorization: 'Bearer local-alice',
  });
  assert.equal(result.status, 401);
  assert.equal(repository.calls.length, 0);
});
