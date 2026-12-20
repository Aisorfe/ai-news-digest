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
const { ConfigService } = require('@nestjs/config');
const {
  TopicGenerationService,
} = require('../dist/topics/topic-generation.service');
const { TopicsRepository } = require('../dist/topics/topics.repository');
const {
  MOCK_TOPIC_PLAN,
  MOCK_TOPIC_TEXT,
} = require('../dist/topics/topic-query.generator');
const { createTopicsApp, request } = require('./topics.helpers.cjs');

function sandboxDenied(error) {
  return error.code === 'EPERM' || error.errors?.some(sandboxDenied);
}
const aliceHeaders = { authorization: 'Bearer local-alice' };
const bobHeaders = { authorization: 'Bearer local-bob' };
const body = { text: MOCK_TOPIC_TEXT };

test(
  'PostgreSQL topics: HTTP, concurrent deduplication, shared queries and rollback',
  {
    skip:
      !process.env.TEST_DATABASE_URL &&
      'Set TEST_DATABASE_URL to a test PostgreSQL database with pgvector',
    timeout: 30000,
  },
  async (t) => {
    const connectionString = process.env.TEST_DATABASE_URL;
    const admin = new Pool({ connectionString, connectionTimeoutMillis: 3000 });
    const schema = `topics_test_${randomUUID().replaceAll('-', '')}`;
    let pool,
      app,
      created = false;
    try {
      try {
        await admin.query('SELECT 1');
      } catch (error) {
        if (sandboxDenied(error)) {
          t.skip('Sandbox denies PostgreSQL connections (EPERM)');
          return;
        }
        throw error;
      }
      await admin.query(`CREATE SCHEMA "${schema}"`);
      created = true;
      pool = new Pool({
        connectionString,
        connectionTimeoutMillis: 3000,
        max: 10,
        options: `-c search_path=${schema},public`,
      });
      assert.equal(
        (await pool.query('SELECT current_schema() AS name')).rows[0].name,
        schema,
      );
      await pool.query("SELECT 'vector'::regtype");
      const migration = readFileSync(
        path.join(__dirname, '../drizzle/0000_init_ai_news_digest.sql'),
        'utf8',
      );
      for (const table of [
        'users',
        'topics',
        'user_topics',
        'search_queries',
        'topic_search_queries',
        'articles',
      ]) {
        const statement = migration.match(
          new RegExp(`CREATE TABLE "${table}" \\([\\s\\S]*?\\n\\);`),
        );
        assert.ok(statement);
        await pool.query(statement[0]);
      }
      for (const statement of migration.matchAll(
        /ALTER TABLE "(?:user_topics|topic_search_queries)"[^;]+;/g,
      )) {
        await pool.query(statement[0].replaceAll('"public".', `"${schema}".`));
      }
      await pool.query(
        readFileSync(
          path.join(__dirname, '../drizzle/0002_purple_thena.sql'),
          'utf8',
        ),
      );
      await pool.query(
        readFileSync(
          path.join(__dirname, '../drizzle/0005_topic_article_rankings.sql'),
          'utf8',
        ).replaceAll('"public".', `"${schema}".`),
      );
      await pool.query(
        readFileSync(
          path.join(__dirname, '../drizzle/0008_last_article_ranking_at.sql'),
          'utf8',
        ),
      );
      for (const migrationName of [
        '0010_article_ranking_scores.sql',
        '0011_topic_min_article_score.sql',
        '0013_left_captain_britain.sql',
        '0014_strong_hellcat.sql',
        '0015_zero_article_ranking_score.sql',
      ]) {
        await pool.query(
          readFileSync(
            path.join(__dirname, '../drizzle', migrationName),
            'utf8',
          ),
        );
      }
      const repository = new TopicsRepository({ db: drizzle(pool) });
      const users = new UsersService(
        new UsersRepository({ db: drizzle(pool) }),
      );
      let generatorBehavior = 'valid';
      const generator = {
        async generate() {
          if (generatorBehavior === 'failure')
            throw new Error('Generation failed');
          if (generatorBehavior === 'invalid') return {};
          return structuredClone(MOCK_TOPIC_PLAN);
        },
      };
      app = await createTopicsApp(repository, generator);
      const worker = new TopicGenerationService(
        { db: drizzle(pool) },
        repository,
        generator,
        new ConfigService({ NODE_ENV: 'test', TOPIC_GENERATOR_MODE: 'mock' }),
      );
      const drain = async () => {
        while (await worker.generateNext()) {}
      };
      const createUser = (sub) => users.getMe({ iss: 'local-dev', sub });
      const counts = async () =>
        (
          await pool.query(`SELECT
      (SELECT count(*)::int FROM topics) AS topics,
      (SELECT count(*)::int FROM user_topics) AS subscriptions,
      (SELECT count(*)::int FROM search_queries) AS queries,
      (SELECT count(*)::int FROM topic_search_queries) AS links`)
        ).rows[0];
      const reset = async () => {
        generatorBehavior = 'valid';
        await pool.query('TRUNCATE users, topics, search_queries CASCADE');
      };

      await t.test(
        'valid token creates topic, missing profile is 404, missing token is 401, trim repetition is 200',
        async () => {
          await reset();
          assert.equal(
            (await request(app, 'GET', '/users/me/topics')).status,
            401,
          );
          const empty = await request(
            app,
            'GET',
            '/users/me/topics',
            undefined,
            aliceHeaders,
          );
          assert.equal(empty.status, 200);
          assert.deepEqual(empty.body, []);
          assert.equal(
            (await request(app, 'POST', '/users/me/topics', body)).status,
            401,
          );
          assert.equal(
            (await request(app, 'POST', '/users/me/topics', body, aliceHeaders))
              .status,
            404,
          );
          const alice = await createUser('alice');
          const first = await request(
            app,
            'POST',
            '/users/me/topics',
            { text: `  ${MOCK_TOPIC_TEXT}  ` },
            aliceHeaders,
          );
          assert.equal(first.status, 201);
          assert.equal(first.body.text, MOCK_TOPIC_TEXT);
          const again = await request(
            app,
            'POST',
            '/users/me/topics',
            body,
            aliceHeaders,
          );
          assert.equal(again.status, 200);
          assert.deepEqual(again.body, first.body);
          assert.equal(first.body.minArticleScore, 6);
          assert.equal(first.body.notificationsEnabled, false);
          const topicUrl = `/users/me/topics/${first.body.id}`;
          assert.equal(
            (
              await request(
                app,
                'PATCH',
                topicUrl,
                { minArticleScore: 0 },
                aliceHeaders,
              )
            ).status,
            400,
          );
          assert.equal(
            (
              await request(
                app,
                'PATCH',
                topicUrl,
                { minArticleScore: 8 },
                bobHeaders,
              )
            ).status,
            404,
          );
          const updated = await request(
            app,
            'PATCH',
            topicUrl,
            { minArticleScore: 8 },
            aliceHeaders,
          );
          assert.equal(updated.status, 200);
          assert.equal(updated.body.minArticleScore, 8);
          const enabled = await request(
            app,
            'PATCH',
            topicUrl,
            { notificationsEnabled: true },
            aliceHeaders,
          );
          assert.equal(enabled.status, 200);
          assert.equal(enabled.body.notificationsEnabled, true);
          assert.equal(enabled.body.minArticleScore, 8);
          assert.equal(
            (
              await request(
                app,
                'PATCH',
                topicUrl,
                { notificationsEnabled: false },
                bobHeaders,
              )
            ).status,
            404,
          );
          assert.equal(
            (
              await request(
                app,
                'PATCH',
                topicUrl,
                { notificationsEnabled: 'false' },
                aliceHeaders,
              )
            ).status,
            400,
          );
          const listed = await request(
            app,
            'GET',
            '/users/me/topics',
            undefined,
            aliceHeaders,
          );
          assert.equal(listed.body[0].minArticleScore, 8);
          assert.equal(listed.body[0].notificationsEnabled, true);
          await drain();
          assert.deepEqual(await counts(), {
            topics: 1,
            subscriptions: 1,
            queries: 5,
            links: 5,
          });
          const stored = (
            await pool.query(
              'SELECT criteria_version, embedding, match_criteria FROM topics',
            )
          ).rows[0];
          assert.equal(stored.criteria_version, 1);
          assert.equal(stored.embedding, null);
          assert.deepEqual(
            stored.match_criteria,
            MOCK_TOPIC_PLAN.matchCriteria,
          );
          assert.deepEqual(
            (
              await pool.query(
                'SELECT user_id, notifications_enabled, critical_only FROM user_topics',
              )
            ).rows[0],
            {
              user_id: alice.id,
              notifications_enabled: true,
              critical_only: false,
            },
          );
        },
      );

      await t.test(
        '20 parallel same-user requests create one topic and one subscription',
        async () => {
          await reset();
          await createUser('alice');
          const responses = await Promise.all(
            Array.from({ length: 20 }, () =>
              request(app, 'POST', '/users/me/topics', body, aliceHeaders),
            ),
          );
          assert.equal(responses.filter((r) => r.status === 201).length, 1);
          assert.equal(responses.filter((r) => r.status === 200).length, 19);
          assert.equal(new Set(responses.map((r) => r.body.id)).size, 1);
          await drain();
          assert.deepEqual(await counts(), {
            topics: 1,
            subscriptions: 1,
            queries: 5,
            links: 5,
          });
        },
      );

      await t.test(
        'parallel users share queries but have separate topics',
        async () => {
          await reset();
          await Promise.all([createUser('alice'), createUser('bob')]);
          const [alice, bob] = await Promise.all([
            request(app, 'POST', '/users/me/topics', body, aliceHeaders),
            request(app, 'POST', '/users/me/topics', body, bobHeaders),
          ]);
          assert.equal(alice.status, 201);
          assert.equal(bob.status, 201);
          assert.notEqual(alice.body.id, bob.body.id);
          for (const [headers, expected] of [
            [aliceHeaders, alice.body],
            [bobHeaders, bob.body],
          ]) {
            const response = await request(
              app,
              'GET',
              '/users/me/topics',
              undefined,
              headers,
            );
            assert.equal(response.status, 200);
            assert.deepEqual(response.body, [expected]);
          }
          await drain();
          assert.deepEqual(await counts(), {
            topics: 2,
            subscriptions: 2,
            queries: 5,
            links: 10,
          });
        },
      );

      await t.test(
        'DELETE removes only the authenticated subscription and can be repeated',
        async () => {
          await reset();
          await createUser('alice');
          const bob = await createUser('bob');
          const topic = (
            await request(app, 'POST', '/users/me/topics', body, aliceHeaders)
          ).body;
          const url = '/users/me/topics/' + topic.id;
          assert.equal((await request(app, 'DELETE', url)).status, 401);
          assert.equal(
            (
              await request(
                app,
                'DELETE',
                '/users/me/topics/invalid',
                undefined,
                aliceHeaders,
              )
            ).status,
            400,
          );
          assert.equal(
            (await request(app, 'DELETE', url, undefined, bobHeaders)).status,
            204,
          );
          assert.deepEqual(
            (
              await request(
                app,
                'GET',
                '/users/me/topics',
                undefined,
                aliceHeaders,
              )
            ).body,
            [topic],
          );
          await pool.query(
            'INSERT INTO user_topics(user_id,topic_id) VALUES ($1,$2)',
            [bob.id, topic.id],
          );
          for (let attempt = 0; attempt < 2; attempt++)
            assert.equal(
              (await request(app, 'DELETE', url, undefined, aliceHeaders))
                .status,
              204,
            );
          assert.deepEqual(
            (
              await request(
                app,
                'GET',
                '/users/me/topics',
                undefined,
                aliceHeaders,
              )
            ).body,
            [],
          );
          assert.deepEqual(
            (
              await request(
                app,
                'GET',
                '/users/me/topics',
                undefined,
                bobHeaders,
              )
            ).body,
            [topic],
          );
          await drain();
          assert.deepEqual(await counts(), {
            topics: 1,
            subscriptions: 1,
            queries: 5,
            links: 5,
          });
        },
      );

      await t.test(
        'reusing search queries preserves every scheduling and polling field',
        async () => {
          await reset();
          await Promise.all([createUser('alice'), createUser('bob')]);
          assert.equal(
            (await request(app, 'POST', '/users/me/topics', body, aliceHeaders))
              .status,
            201,
          );
          await drain();
          await pool.query(`UPDATE search_queries SET next_poll_at = '2030-01-01T00:00:00Z',
        last_polled_at = '2026-01-01T00:00:00Z', last_success_at = '2026-01-01T00:00:00Z',
        last_http_status = 200, consecutive_failures = 2`);
          const before = (
            await pool.query('SELECT * FROM search_queries ORDER BY id')
          ).rows;
          assert.equal(
            (await request(app, 'POST', '/users/me/topics', body, bobHeaders))
              .status,
            201,
          );
          await drain();
          assert.deepEqual(
            (await pool.query('SELECT * FROM search_queries ORDER BY id')).rows,
            before,
          );
        },
      );

      await t.test(
        'generation errors retry and preserve the topic',
        async () => {
          await reset();
          await createUser('alice');
          generatorBehavior = 'failure';
          const response = await request(
            app,
            'POST',
            '/users/me/topics',
            body,
            aliceHeaders,
          );
          assert.equal(response.status, 201);
          assert.equal(response.body.generationStatus, 'pending');
          assert.deepEqual(await counts(), {
            topics: 1,
            subscriptions: 1,
            queries: 0,
            links: 0,
          });
          const status = async () =>
            (await pool.query('SELECT generation_status FROM topics')).rows[0]
              .generation_status;
          for (let attempt = 0; attempt < 3; attempt++) {
            await pool.query(
              'UPDATE topics SET generation_available_at = now()',
            );
            await worker.generateNext();
            assert.equal(await status(), attempt === 2 ? 'failed' : 'pending');
            generatorBehavior = 'invalid';
          }
          const url = '/users/me/topics/' + response.body.id + '/retry';
          await createUser('bob');
          assert.equal(
            (await request(app, 'POST', url, undefined, bobHeaders)).status,
            404,
          );
          assert.equal(
            (await request(app, 'POST', url, undefined, aliceHeaders)).body
              .generationStatus,
            'pending',
          );
          generatorBehavior = 'valid';
          await drain();
          assert.equal(await status(), 'ready');
          assert.deepEqual(await counts(), {
            topics: 1,
            subscriptions: 1,
            queries: 5,
            links: 5,
          });
        },
      );

      await t.test(
        'concurrent workers claim once and expired claims cannot overwrite results',
        async () => {
          await reset();
          await createUser('alice');
          const response = await request(
            app,
            'POST',
            '/users/me/topics',
            body,
            aliceHeaders,
          );
          let release;
          let started;
          const entered = new Promise((resolve) => {
            started = resolve;
          });
          const slow = new TopicGenerationService(
            { db: drizzle(pool) },
            repository,
            {
              async generate() {
                started();
                return new Promise((resolve) => {
                  release = resolve;
                });
              },
            },
            new ConfigService({
              NODE_ENV: 'test',
              TOPIC_GENERATOR_MODE: 'mock',
            }),
          );
          const running = slow.generateNext();
          try {
            await entered;
            assert.equal(await worker.generateNext(), false);
            await pool.query(
              'UPDATE topics SET generation_available_at = now()',
            );
            assert.equal(await worker.generateNext(), true);
            const stalePlan = structuredClone(MOCK_TOPIC_PLAN);
            stalePlan.matchCriteria.description = 'Stale result';
            release(stalePlan);
            await running;
            const row = (
              await pool.query(
                'SELECT generation_status, generation_attempts, match_criteria FROM topics WHERE id = $1',
                [response.body.id],
              )
            ).rows[0];
            assert.equal(row.generation_status, 'ready');
            assert.equal(row.generation_attempts, 2);
            assert.deepEqual(row.match_criteria, MOCK_TOPIC_PLAN.matchCriteria);
            assert.deepEqual(await counts(), {
              topics: 1,
              subscriptions: 1,
              queries: 5,
              links: 5,
            });
          } finally {
            release?.(MOCK_TOPIC_PLAN);
            await running;
          }
        },
      );

      await t.test(
        'removing the last subscription during generation discards the result',
        async () => {
          await reset();
          await createUser('alice');
          const response = await request(
            app,
            'POST',
            '/users/me/topics',
            body,
            aliceHeaders,
          );
          const deletingWorker = new TopicGenerationService(
            { db: drizzle(pool) },
            repository,
            {
              async generate() {
                await request(
                  app,
                  'DELETE',
                  '/users/me/topics/' + response.body.id,
                  undefined,
                  aliceHeaders,
                );
                return MOCK_TOPIC_PLAN;
              },
            },
            new ConfigService({
              NODE_ENV: 'test',
              TOPIC_GENERATOR_MODE: 'mock',
            }),
          );
          assert.equal(await deletingWorker.generateNext(), true);
          assert.equal(await worker.generateNext(), false);
          assert.deepEqual(await counts(), {
            topics: 1,
            subscriptions: 0,
            queries: 0,
            links: 0,
          });
        },
      );

      await t.test(
        'saving failure rolls back generation but preserves topic and subscription',
        async () => {
          await reset();
          await createUser('alice');
          // Сбой на второй связи: первая связь и оба поисковых запроса уже были вставлены.
          await pool.query(`CREATE FUNCTION fail_topic_link() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF EXISTS (SELECT 1 FROM topic_search_queries WHERE topic_id = NEW.topic_id) THEN
            RAISE EXCEPTION 'Simulated saving failure';
          END IF;
          RETURN NEW;
        END $$`);
          await pool.query(
            'CREATE TRIGGER fail_link BEFORE INSERT ON topic_search_queries FOR EACH ROW EXECUTE FUNCTION fail_topic_link()',
          );
          try {
            assert.equal(
              (
                await request(
                  app,
                  'POST',
                  '/users/me/topics',
                  body,
                  aliceHeaders,
                )
              ).status,
              201,
            );
            await worker.generateNext();
            assert.deepEqual(await counts(), {
              topics: 1,
              subscriptions: 1,
              queries: 0,
              links: 0,
            });
          } finally {
            await pool.query('DROP TRIGGER fail_link ON topic_search_queries');
            await pool.query('DROP FUNCTION fail_topic_link()');
          }
        },
      );
    } finally {
      if (app) await app.close();
      if (pool) await pool.end();
      if (created) await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
      await admin.end();
    }
  },
);
