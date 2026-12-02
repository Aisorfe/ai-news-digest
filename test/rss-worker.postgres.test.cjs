require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const { drizzle } = require('drizzle-orm/node-postgres');
const { ConfigService } = require('@nestjs/config');
const { Logger } = require('@nestjs/common');
const {
  RssWorkerRepository,
} = require('../dist/rss-worker/rss-worker.repository');
const { SourceRequestGate } = require('../dist/rss-worker/source-request-gate');
const {
  GoogleNewsRssAdapter,
} = require('../dist/rss-worker/google-news-rss.adapter');
const {
  GoogleNewsBatchResolver,
} = require('../dist/rss-worker/google-news-batch-resolver');
const {
  GoogleNewsLinkCacheRepository,
} = require('../dist/rss-worker/google-news-link-cache.repository');
const { RssWorkerService } = require('../dist/rss-worker/rss-worker.service');
Logger.overrideLogger(false);
const denied = (error) =>
  ['EPERM', 'EACCES'].includes(error.code) || error.errors?.some(denied);

function xml(links) {
  const pubDate = new Date(Date.now() - 60_000).toUTCString();
  return `<rss version="2.0"><channel>${links.map((link) => `<item><title>A Utah story</title><link>${link.replaceAll('&', '&amp;')}</link><pubDate>${pubDate}</pubDate><source>Test publisher</source></item>`).join('')}</channel></rss>`;
}

test(
  'RSS worker with real PostgreSQL and a local HTTP RSS server',
  {
    skip:
      !process.env.TEST_DATABASE_URL &&
      'Set TEST_DATABASE_URL to a test PostgreSQL database with pgvector',
    timeout: 30000,
  },
  async (t) => {
    const admin = new Pool({
      connectionString: process.env.TEST_DATABASE_URL,
      connectionTimeoutMillis: 3000,
    });
    const schema = `rss_test_${randomUUID().replaceAll('-', '')}`;
    let pool,
      created = false,
      baseUrl;
    const calls = new Map();
    let articleRequests = 0;
    const googleUrl =
      'https://news.google.com/rss/articles/CBMiABCDEFGHIJKLMNOP1234567890';
    const server = createServer((req, res) => {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname !== '/rss') {
        articleRequests++;
        res.writeHead(500).end('Article text must not be downloaded');
        return;
      }
      const query = url.searchParams.get('q');
      calls.set(query, (calls.get(query) || 0) + 1);
      if (query === 'limited') {
        res.writeHead(429, { 'Retry-After': '2' }).end('Rate limited');
        return;
      }
      if (query === 'invalid') {
        res
          .writeHead(200, { 'Content-Type': 'text/html' })
          .end('<html>Invalid RSS</html>');
        return;
      }
      const links =
        query === 'two-articles'
          ? [`${baseUrl}/article/a`, `${baseUrl}/article/b`]
          : query.startsWith('cache-')
            ? [googleUrl]
            : [`${baseUrl}/article/a?id=7&utm_source=${query}#section`];
      res
        .writeHead(200, { 'Content-Type': 'application/rss+xml' })
        .end(xml(links));
    });
    const workers = [];
    try {
      try {
        await new Promise((resolve, reject) => {
          server.once('error', reject);
          server.listen(0, '127.0.0.1', resolve);
        });
        await admin.query('SELECT 1');
      } catch (error) {
        if (denied(error)) {
          t.skip(
            'Sandbox denies local HTTP listening or PostgreSQL connections (EPERM/EACCES)',
          );
          return;
        }
        throw error;
      }
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      await admin.query(`CREATE SCHEMA "${schema}"`);
      created = true;
      pool = new Pool({
        connectionString: process.env.TEST_DATABASE_URL,
        connectionTimeoutMillis: 3000,
        max: 5,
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
      const tables = [
        'users',
        'topics',
        'user_topics',
        'search_queries',
        'topic_search_queries',
        'articles',
        'query_articles',
      ];
      for (const table of tables) {
        const statement = migration.match(
          new RegExp(`CREATE TABLE "${table}" \\([\\s\\S]*?\\n\\);`),
        );
        assert.ok(statement, table);
        await pool.query(statement[0]);
      }
      for (const statement of migration.matchAll(
        /ALTER TABLE "(?:user_topics|topic_search_queries|query_articles)"[^;]+;/g,
      )) {
        await pool.query(statement[0].replaceAll('"public".', `"${schema}".`));
      }
      for (const migrationName of [
        '0001_fearless_lockjaw.sql',
        '0002_purple_thena.sql',
        '0003_swift_thing.sql',
      ]) {
        await pool.query(
          readFileSync(
            path.join(__dirname, '../drizzle', migrationName),
            'utf8',
          ),
        );
      }
      const repository = new RssWorkerRepository({ db: drizzle(pool) });
      const settings = new ConfigService({
        GOOGLE_NEWS_RSS_URL: `${baseUrl}/rss`,
        RSS_SOURCE_MIN_INTERVAL_MS: 1,
        RSS_RETRY_BASE_MS: 50,
        RSS_RETRY_MAX_MS: 3000,
      });
      const newWorker = (resolver = new GoogleNewsBatchResolver()) => {
        const gate = new SourceRequestGate(settings);
        const adapter = new GoogleNewsRssAdapter(
          settings,
          gate,
          resolver,
          new GoogleNewsLinkCacheRepository({ db: drizzle(pool) }),
        );
        const worker = new RssWorkerService(
          settings,
          repository,
          adapter,
          gate,
        );
        workers.push(worker);
        return worker;
      };
      const reset = async () => {
        await pool.query(
          'TRUNCATE users,topics,search_queries,articles,google_news_link_cache CASCADE',
        );
        calls.clear();
        articleRequests = 0;
      };
      const addTopic = async (label, active = true) => {
        const user = (
          await pool.query(
            "INSERT INTO users(auth_issuer,auth_subject) VALUES ('test',$1) RETURNING id",
            [randomUUID()],
          )
        ).rows[0];
        const topic = (
          await pool.query(
            "INSERT INTO topics(topic_text,match_criteria) VALUES ($1,'{}') RETURNING id",
            [label],
          )
        ).rows[0];
        if (active)
          await pool.query(
            'INSERT INTO user_topics(user_id,topic_id) VALUES ($1,$2)',
            [user.id, topic.id],
          );
        return topic.id;
      };
      const addQuery = async (
        text,
        source = 'google_news_rss',
        due = '2000-01-01T00:00:00Z',
      ) =>
        (
          await pool.query(
            'INSERT INTO search_queries(source,query_text,normalized_query,next_poll_at) VALUES($1,$2,$2,$3) RETURNING id',
            [source, text, due],
          )
        ).rows[0].id;
      const link = (queryId, topicId) =>
        pool.query(
          'INSERT INTO topic_search_queries(topic_id,search_query_id) VALUES($1,$2)',
          [topicId, queryId],
        );
      const activeQuery = async (text) => {
        const id = await addQuery(text);
        await link(id, await addTopic(text));
        return id;
      };
      const counts = async () =>
        (
          await pool.query(
            'SELECT (SELECT count(*)::int FROM articles) AS articles,(SELECT count(*)::int FROM query_articles) AS links',
          )
        ).rows[0];

      await t.test(
        'shared query is polled once, unsubscribed queries are skipped',
        async () => {
          await reset();
          const shared = await addQuery('shared');
          await link(shared, await addTopic('topic-one'));
          await link(shared, await addTopic('topic-two'));
          const other = await activeQuery('other');
          const inactive = await addQuery('inactive');
          await link(inactive, await addTopic('unsubscribed', false));
          await pool.query(
            'UPDATE search_queries SET consecutive_failures=3 WHERE id=$1',
            [shared],
          );
          const worker = newWorker();
          await worker.runOnce();
          assert.equal(calls.get('shared'), 1);
          assert.equal(calls.get('other'), 1);
          assert.equal(calls.has('inactive'), false);
          const schedules = (
            await pool.query(
              'SELECT id,last_http_status,consecutive_failures,extract(epoch from(next_poll_at-last_success_at))*1000 AS interval_ms FROM search_queries WHERE id=ANY($1::uuid[])',
              [[shared, other]],
            )
          ).rows;
          assert.equal(
            Math.round(
              Number(schedules.find((q) => q.id === shared).interval_ms),
            ),
            3600000,
          );
          assert.equal(
            Math.round(
              Number(schedules.find((q) => q.id === other).interval_ms),
            ),
            3600000,
          );
          assert.equal(
            schedules.find((q) => q.id === shared).consecutive_failures,
            0,
          );
          assert.equal(
            schedules.find((q) => q.id === shared).last_http_status,
            200,
          );
          assert.equal(articleRequests, 0);
          await worker.beforeApplicationShutdown();
        },
      );

      await t.test(
        'link cache survives restart and refreshes after expiry',
        async () => {
          await reset();
          let resolutions = 0;
          const resolver = {
            async prepare(url) {
              assert.equal(url, googleUrl);
              resolutions++;
              return { canonicalUrl: `${baseUrl}/article/a` };
            },
          };
          await activeQuery('cache-first');
          const first = newWorker(resolver);
          await first.runOnce();
          assert.equal(resolutions, 1);
          await first.beforeApplicationShutdown();

          await activeQuery('cache-second');
          const restarted = newWorker(resolver);
          await restarted.runOnce();
          assert.equal(resolutions, 1);
          assert.deepEqual(await counts(), { articles: 1, links: 2 });
          await pool.query(
            "UPDATE google_news_link_cache SET expires_at = now() - interval '1 second'",
          );
          await activeQuery('cache-third');
          await restarted.runOnce();
          assert.equal(resolutions, 2);
          assert.deepEqual(await counts(), { articles: 1, links: 3 });
          await restarted.beforeApplicationShutdown();
        },
      );

      await t.test(
        'one article found by two queries has two links and retains processed status',
        async () => {
          await reset();
          const first = await activeQuery('first');
          const worker = newWorker();
          await worker.runOnce();
          const before = (await pool.query('SELECT * FROM articles')).rows[0];
          assert.equal(before.processing_status, 'pending');
          assert.equal(before.canonical_url, `${baseUrl}/article/a?id=7`);
          assert.equal(before.publisher, 'Test publisher');
          assert.equal(before.extracted_text, null);
          await pool.query(
            "UPDATE articles SET processing_status='processed' WHERE id=$1",
            [before.id],
          );
          const second = await activeQuery('second');
          await worker.runOnce();
          assert.deepEqual(await counts(), { articles: 1, links: 2 });
          const after = (await pool.query('SELECT * FROM articles')).rows[0];
          assert.equal(after.id, before.id);
          assert.equal(after.processing_status, 'processed');
          assert.deepEqual(
            (
              await pool.query(
                'SELECT search_query_id FROM query_articles ORDER BY search_query_id',
              )
            ).rows
              .map((q) => q.search_query_id)
              .sort(),
            [first, second].sort(),
          );
          assert.equal(articleRequests, 0);
          await worker.beforeApplicationShutdown();
        },
      );

      await t.test(
        'repeat poll preserves article identity and does not duplicate query links',
        async () => {
          await reset();
          const id = await activeQuery('repeat');
          const worker = newWorker();
          await worker.runOnce();
          const before = (await pool.query('SELECT * FROM articles')).rows;
          await pool.query(
            "UPDATE search_queries SET next_poll_at='2000-01-01' WHERE id=$1",
            [id],
          );
          await worker.runOnce();
          assert.equal(calls.get('repeat'), 2);
          assert.deepEqual(await counts(), { articles: 1, links: 1 });
          assert.deepEqual(
            (await pool.query('SELECT * FROM articles')).rows,
            before,
          );
          await worker.beforeApplicationShutdown();
        },
      );

      await t.test(
        '429 persists a source-wide pause, including after worker restart and for new queries',
        async () => {
          await reset();
          const limited = await activeQuery('limited');
          const after = await activeQuery('after');
          await pool.query(
            "UPDATE search_queries SET next_poll_at='2000-01-02' WHERE id=$1",
            [after],
          );
          const unrelated = await addQuery('other-source', 'another_source');
          const worker = newWorker();
          const start = Date.now();
          await worker.runOnce();
          assert.equal(calls.get('limited'), 1);
          assert.equal(calls.has('after'), false);
          const rows = (await pool.query('SELECT * FROM search_queries')).rows;
          const failed = rows.find((q) => q.id === limited);
          assert.equal(failed.last_http_status, 429);
          assert.equal(failed.consecutive_failures, 1);
          assert.ok(failed.next_poll_at.getTime() >= start + 2000);
          assert.ok(
            rows.find((q) => q.id === after).next_poll_at.getTime() >=
              failed.next_poll_at.getTime(),
          );
          assert.equal(rows.find((q) => q.id === after).last_polled_at, null);
          assert.equal(
            rows.find((q) => q.id === after).consecutive_failures,
            0,
          );
          assert.ok(
            rows.find((q) => q.id === unrelated).next_poll_at.getTime() < start,
          );
          await worker.beforeApplicationShutdown();
          await activeQuery('new-during-pause');
          const restarted = newWorker();
          await restarted.runOnce();
          assert.equal(calls.size, 1);
          assert.deepEqual(await counts(), { articles: 0, links: 0 });
          await restarted.beforeApplicationShutdown();
        },
      );

      await t.test(
        'invalid RSS increments failures, preserves last success and backs off',
        async () => {
          await reset();
          const id = await activeQuery('invalid');
          await pool.query(
            "UPDATE search_queries SET last_success_at='2026-01-01' WHERE id=$1",
            [id],
          );
          const worker = newWorker();
          const before = Date.now();
          await worker.runOnce();
          const row = (
            await pool.query('SELECT * FROM search_queries WHERE id=$1', [id])
          ).rows[0];
          assert.equal(row.consecutive_failures, 1);
          assert.equal(row.last_http_status, 200);
          assert.equal(
            row.last_success_at.toISOString(),
            '2026-01-01T00:00:00.000Z',
          );
          assert.ok(row.next_poll_at.getTime() >= before + 50);
          assert.deepEqual(await counts(), { articles: 0, links: 0 });
          await worker.beforeApplicationShutdown();
        },
      );

      await t.test(
        'a save error rolls back articles and links together with the success schedule',
        async () => {
          await reset();
          const id = await activeQuery('two-articles');
          await pool.query(
            `CREATE FUNCTION fail_query_link() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Test save failure'; END $$`,
          );
          await pool.query(
            'CREATE TRIGGER fail_link BEFORE INSERT ON query_articles FOR EACH ROW EXECUTE FUNCTION fail_query_link()',
          );
          const worker = newWorker();
          try {
            await worker.runOnce();
            assert.deepEqual(await counts(), { articles: 0, links: 0 });
            const row = (
              await pool.query('SELECT * FROM search_queries WHERE id=$1', [id])
            ).rows[0];
            assert.equal(row.last_success_at, null);
            assert.equal(row.consecutive_failures, 1);
            assert.equal(row.last_http_status, 200);
          } finally {
            await worker.beforeApplicationShutdown();
            await pool.query('DROP TRIGGER fail_link ON query_articles');
            await pool.query('DROP FUNCTION fail_query_link()');
          }
        },
      );
    } finally {
      for (const worker of workers) await worker.beforeApplicationShutdown();
      if (pool) await pool.end();
      if (created) await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
      await admin.end();
      if (server.listening) {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
    }
  },
);
