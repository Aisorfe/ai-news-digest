require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { UnauthorizedException } = require('@nestjs/common');
const { UsersService } = require('../dist/users/users.service');
const { parseUpdateUser } = require('../dist/users/update-user.dto');
const { repositoryDouble, createApp, request } = require('./users.helpers.cjs');

test('DTO rejects missing, invalid and additional fields', () => {
  for (const value of [
    undefined,
    null,
    {},
    [],
    'short',
    { summaryLength: null },
    { summaryLength: 1 },
    { summaryLength: 'long' },
    { summaryLength: ['short'] },
    { summaryLength: 'SHORT' },
    { summaryLength: 'short', id: randomUUID() },
    { summaryLength: 'short', email: 'other@example.com' },
    { summaryLength: 'short', auth_subject: 'other' },
    { summaryLength: 'short', notificationsEnabled: true },
  ]) {
    assert.throws(
      () => parseUpdateUser(value),
      (error) => error.getStatus() === 400,
    );
  }
  for (const summaryLength of ['short', 'standard']) {
    assert.deepEqual(parseUpdateUser({ summaryLength }), { summaryLength });
  }
});

test('HTTP routes deny access until a verified authenticator is connected', async (t) => {
  const repository = repositoryDouble();
  const app = await createApp(repository);
  t.after(() => app.close());
  for (const method of ['GET', 'PATCH']) {
    for (const headers of [
      {},
      { authorization: 'Bearer forged-token', 'x-user-id': randomUUID() },
    ]) {
      const response = await request(
        app,
        method,
        '/users/me?iss=fake&sub=victim',
        method === 'PATCH' ? { summaryLength: 'short' } : undefined,
        headers,
      );
      assert.equal(response.status, 401);
    }
  }
  assert.equal(repository.calls.length, 0);
});

test('HTTP uses verified identity, returns only profile fields and rejects unsafe PATCH', async (t) => {
  const repository = repositoryDouble();
  let identity = {
    iss: 'https://issuer.example',
    sub: 'alice',
    email: 'alice@example.com',
  };
  const app = await createApp(repository, {
    async authenticate() {
      return identity;
    },
  });
  t.after(() => app.close());
  const get = await request(
    app,
    'GET',
    '/users/me?iss=forged&sub=bob&id=victim',
  );
  assert.equal(get.status, 200);
  assert.deepEqual(
    Object.keys(get.body).sort(),
    ['id', 'email', 'summaryLength', 'createdAt', 'updatedAt'].sort(),
  );
  assert.equal(get.body.summaryLength, 'standard');
  assert.equal(get.body.email, 'alice@example.com');
  assert.equal(get.body.createdAt, '2026-01-01T00:00:00.000Z');
  assert.equal(repository.calls[0].identity.sub, 'alice');

  for (const body of [
    undefined,
    null,
    [],
    {},
    { summaryLength: 'invalid' },
    { summaryLength: 'short', id: 'bob' },
  ]) {
    const count = repository.calls.length;
    const response = await request(app, 'PATCH', '/users/me', body);
    assert.equal(response.status, 400);
    assert.equal(
      repository.calls.length,
      count,
      'invalid settings must not reach the database',
    );
  }
  const patch = await request(app, 'PATCH', '/users/me?sub=bob', {
    summaryLength: 'short',
  });
  assert.equal(patch.status, 200);
  assert.equal(patch.body.id, get.body.id);
  assert.equal(patch.body.summaryLength, 'short');

  identity = { iss: 'https://issuer.example', sub: 'bob' };
  const bob = await request(app, 'GET', '/users/me');
  assert.notEqual(bob.body.id, get.body.id);
  assert.equal(bob.body.summaryLength, 'standard');
  identity = { iss: 'https://issuer.example', sub: 'alice' };
  const alice = await request(app, 'GET', '/users/me');
  assert.equal(alice.body.summaryLength, 'short');
  assert.equal(alice.body.email, 'alice@example.com');
});

test('invalid authenticated context is rejected before database access', async (t) => {
  const repository = repositoryDouble();
  let identity;
  const app = await createApp(repository, {
    async authenticate() {
      return identity;
    },
  });
  t.after(() => app.close());
  for (identity of [
    undefined,
    {},
    { iss: '', sub: 'x' },
    { iss: 'issuer', sub: '' },
    { iss: 'issuer', sub: 'x', email: null },
  ]) {
    const response = await request(app, 'GET', '/users/me?iss=issuer&sub=x');
    assert.equal(response.status, 401);
  }
  assert.equal(repository.calls.length, 0);
});

test('service rejects invalid updates and identity without writing', () => {
  const repository = repositoryDouble();
  const service = new UsersService(repository);
  assert.throws(() => service.getMe({ iss: 'issuer' }), UnauthorizedException);
  assert.throws(() =>
    service.updateMe(
      { iss: 'issuer', sub: 'alice' },
      { summaryLength: 'invalid' },
    ),
  );
  assert.throws(() =>
    service.updateMe(
      { iss: 'issuer', sub: 'alice' },
      { summaryLength: 'short', sub: 'bob' },
    ),
  );
  assert.equal(repository.calls.length, 0);
});
