require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const { drizzle } = require('drizzle-orm/node-postgres');
const { UsersRepository } = require('../dist/users/users.repository');
const { UsersService } = require('../dist/users/users.service');
const { createMockApp, request } = require('./users.helpers.cjs');

function isSandboxDenied(error) {
  return error.code === 'EPERM' || error.errors?.some(isSandboxDenied);
}

test(
  'PostgreSQL: concurrent creation, isolation, email sync and timestamps',
  {
    skip:
      !process.env.TEST_DATABASE_URL &&
      'Set TEST_DATABASE_URL to a disposable PostgreSQL database',
    timeout: 30000,
  },
  async (t) => {
    const connectionString = process.env.TEST_DATABASE_URL;
    const admin = new Pool({ connectionString, connectionTimeoutMillis: 3000 });
    const schemaName = `users_test_${randomUUID().replaceAll('-', '')}`;
    let pool;
    let created = false;
    try {
      try {
        await admin.query('SELECT 1');
      } catch (error) {
        if (isSandboxDenied(error)) {
          t.skip('Sandbox denies PostgreSQL connections (EPERM)');
          return;
        }
        throw error;
      }
      await admin.query(`CREATE SCHEMA "${schemaName}"`);
      created = true;
      pool = new Pool({
        connectionString,
        connectionTimeoutMillis: 3000,
        max: 10,
        options: `-c search_path=${schemaName}`,
      });
      assert.equal(
        (await pool.query('SELECT current_schema() AS name')).rows[0].name,
        schemaName,
      );
      // Создаём только users в отдельной схеме, не меняя существующие таблицы.
      const migration = readFileSync(
        path.join(__dirname, '../drizzle/0000_init_ai_news_digest.sql'),
        'utf8',
      );
      const createUsers = migration.match(
        /CREATE TABLE "users" \([\s\S]*?\n\);/,
      );
      assert.ok(createUsers, 'Initial migration must define users');
      await pool.query(createUsers[0]);
      const repository = new UsersRepository({ db: drizzle(pool) });
      const service = new UsersService(repository);
      const alice = {
        iss: 'https://issuer.example',
        sub: 'alice',
        email: 'alice@example.com',
      };
      const timestamp = async (id) =>
        (
          await pool.query(
            'SELECT updated_at::text AS value FROM users WHERE id = $1',
            [id],
          )
        ).rows[0].value;

      await t.test(
        'local Bearer auth: POST creates once, PATCH persists, Bob is isolated, invalid token is denied',
        async () => {
          const app = await createMockApp(repository);
          const aliceHeaders = { authorization: 'Bearer local-alice' };
          const bobHeaders = { authorization: 'Bearer local-bob' };
          try {
            const first = await request(
              app,
              'POST',
              '/users/me',
              undefined,
              aliceHeaders,
            );
            assert.equal(first.status, 200);
            assert.equal(first.body.summaryLength, 'standard');
            const again = await request(
              app,
              'POST',
              '/users/me',
              undefined,
              aliceHeaders,
            );
            assert.equal(again.status, 200);
            assert.equal(again.body.id, first.body.id);
            const patch = await request(
              app,
              'PATCH',
              '/users/me',
              { summaryLength: 'short' },
              aliceHeaders,
            );
            assert.equal(patch.status, 200);
            const aliceProfile = await request(
              app,
              'GET',
              '/users/me',
              undefined,
              aliceHeaders,
            );
            assert.equal(aliceProfile.body.summaryLength, 'short');
            const bobProfile = await request(
              app,
              'POST',
              '/users/me',
              undefined,
              bobHeaders,
            );
            assert.equal(bobProfile.status, 200);
            assert.notEqual(bobProfile.body.id, first.body.id);
            assert.equal(bobProfile.body.summaryLength, 'standard');
            for (const headers of [{}, { authorization: 'Bearer invalid' }]) {
              for (const method of ['GET', 'POST', 'PATCH']) {
                assert.equal(
                  (
                    await request(
                      app,
                      method,
                      '/users/me',
                      method === 'PATCH'
                        ? { summaryLength: 'short' }
                        : undefined,
                      headers,
                    )
                  ).status,
                  401,
                );
              }
            }
            const stored = (
              await pool.query(
                'SELECT auth_issuer, auth_subject, summary_length FROM users ORDER BY auth_subject',
              )
            ).rows;
            assert.deepEqual(stored, [
              {
                auth_issuer: 'local-dev',
                auth_subject: 'alice',
                summary_length: 'short',
              },
              {
                auth_issuer: 'local-dev',
                auth_subject: 'bob',
                summary_length: 'standard',
              },
            ]);
          } finally {
            await app.close();
            await pool.query(
              "DELETE FROM users WHERE auth_issuer = 'local-dev'",
            );
          }
        },
      );

      await t.test(
        '20 concurrent first requests create exactly one user',
        async () => {
          const profiles = await Promise.all(
            Array.from({ length: 20 }, () => service.getMe(alice)),
          );
          assert.equal(new Set(profiles.map((user) => user.id)).size, 1);
          assert.equal(
            Number(
              (await pool.query('SELECT count(*) FROM users')).rows[0].count,
            ),
            1,
          );
          assert.equal(profiles[0].summaryLength, 'standard');
          assert.equal(profiles[0].email, alice.email);
          assert.ok(
            profiles.every(
              (user) =>
                user.createdAt === profiles[0].createdAt &&
                user.updatedAt === profiles[0].updatedAt,
            ),
          );
        },
      );

      await t.test(
        'email updates only when present and changed; no-op preserves timestamp',
        async () => {
          const first = await service.getMe(alice);
          const original = await timestamp(first.id);
          await service.getMe({ iss: alice.iss, sub: alice.sub });
          await service.getMe(alice);
          assert.equal(await timestamp(first.id), original);
          await pool.query('SELECT pg_sleep(0.01)');
          const updated = await service.getMe({
            ...alice,
            email: 'new@example.com',
          });
          assert.equal(updated.email, 'new@example.com');
          assert.equal(updated.createdAt, first.createdAt);
          assert.notEqual(await timestamp(first.id), original);
          const changed = await timestamp(first.id);
          const preserved = await service.getMe({
            iss: alice.iss,
            sub: alice.sub,
          });
          assert.equal(preserved.email, 'new@example.com');
          assert.equal(await timestamp(first.id), changed);
        },
      );

      await t.test(
        'PATCH changes only the current profile and advances timestamp only on change',
        async () => {
          const identity = { iss: alice.iss, sub: alice.sub };
          const first = await service.getMe(identity);
          const bob = await service.getMe({ iss: alice.iss, sub: 'bob' });
          const otherIssuer = await service.getMe({
            iss: 'https://other.example',
            sub: alice.sub,
          });
          assert.notEqual(first.id, bob.id);
          assert.notEqual(first.id, otherIssuer.id);
          const before = await timestamp(first.id);
          await pool.query('SELECT pg_sleep(0.01)');
          const updated = await service.updateMe(identity, {
            summaryLength: 'short',
          });
          assert.equal(updated.id, first.id);
          assert.equal(updated.summaryLength, 'short');
          assert.notEqual(await timestamp(first.id), before);
          const changed = await timestamp(first.id);
          await service.updateMe(identity, { summaryLength: 'short' });
          assert.equal(await timestamp(first.id), changed);
          const gets = await Promise.all(
            Array.from({ length: 10 }, () => service.getMe(identity)),
          );
          assert.ok(gets.every((user) => user.summaryLength === 'short'));
          assert.equal(await timestamp(first.id), changed);
          assert.equal(
            (await service.getMe({ iss: alice.iss, sub: 'bob' })).summaryLength,
            'standard',
          );
          assert.equal(
            (
              await service.getMe({
                iss: 'https://other.example',
                sub: alice.sub,
              })
            ).summaryLength,
            'standard',
          );
          const restored = await service.updateMe(identity, {
            summaryLength: 'standard',
          });
          assert.equal(restored.summaryLength, 'standard');
        },
      );

      await t.test(
        'invalid or cross-user updates leave database unchanged',
        async () => {
          const before = (await pool.query('SELECT * FROM users ORDER BY id'))
            .rows;
          for (const body of [
            {},
            { summaryLength: 'long' },
            { summaryLength: 'short', id: 'victim' },
          ]) {
            assert.throws(
              () => service.updateMe(alice, body),
              (error) => error.getStatus() === 400,
            );
          }
          const after = (await pool.query('SELECT * FROM users ORDER BY id'))
            .rows;
          assert.deepEqual(after, before);
        },
      );
    } finally {
      if (pool) await pool.end();
      if (created) await admin.query(`DROP SCHEMA "${schemaName}" CASCADE`);
      await admin.end();
    }
  },
);
