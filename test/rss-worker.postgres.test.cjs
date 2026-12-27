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
const { Logger, Module, UnauthorizedException } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { AuthGuard, Authenticator } = require('../dist/auth/auth');
const { EventsRepository } = require('../dist/events/events.repository');
const { FeedController } = require('../dist/events/feed.controller');
const { request } = require('./users.helpers.cjs');
const {
  RssWorkerRepository,
} = require('../dist/rss-worker/polling/rss-worker.repository');
const {
  SourceRequestGate,
} = require('../dist/rss-worker/polling/source-request-gate');
const {
  GoogleNewsRssAdapter,
} = require('../dist/rss-worker/polling/google-news-rss.adapter');
const {
  GoogleNewsBatchResolver,
} = require('../dist/rss-worker/polling/google-news-batch-resolver');
const {
  GoogleNewsLinkCacheRepository,
} = require('../dist/rss-worker/polling/google-news-link-cache.repository');
const {
  RssWorkerService,
} = require('../dist/rss-worker/polling/rss-worker.service');
const {
  TopicEventRepository,
} = require('../dist/rss-worker/topic-event-matching/topic-event.repository');
const { TopicsRepository } = require('../dist/topics/topics.repository');
const {
  RankingService,
} = require('../dist/rss-worker/ranking/ranking.service');
const {
  ArticleProcessingRepository,
} = require('../dist/rss-worker/article-processing/article-processing.repository');
const {
  ArticleEventSummarizer,
} = require('../dist/rss-worker/article-processing/article-event.summarizer');
const { WorkerStatusController } = require('../dist/worker-status.controller');
const {
  ArticleEventMatcher,
} = require('../dist/rss-worker/article-processing/article-event.matcher');
const {
  ArticleSummaryEmbedder,
} = require('../dist/rss-worker/article-processing/article-summary.embedder');
const {
  RouterAiTopicQueryGenerator,
} = require('../dist/topics/routerai-topic-query.generator');
const {
  TopicEventMatcher,
} = require('../dist/rss-worker/topic-event-matching/topic-event-matcher');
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
      const search = url.searchParams.get('q');
      const suffix = ' when:24h';
      if (!search?.endsWith(suffix)) {
        res.writeHead(400).end('Expected a 24-hour search window');
        return;
      }
      const query = search.slice(0, -suffix.length);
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
        'stories',
        'events',
        'event_articles',
        'topic_events',
      ];
      for (const table of tables) {
        const statement = migration.match(
          new RegExp(`CREATE TABLE "${table}" \\([\\s\\S]*?\\n\\);`),
        );
        assert.ok(statement, table);
        await pool.query(statement[0]);
      }
      for (const statement of migration.matchAll(
        /ALTER TABLE "(?:user_topics|topic_search_queries|query_articles|events|event_articles|topic_events)"[^;]+;/g,
      )) {
        await pool.query(statement[0].replaceAll('"public".', `"${schema}".`));
      }
      for (const migrationName of [
        '0001_fearless_lockjaw.sql',
        '0002_purple_thena.sql',
        '0003_swift_thing.sql',
        '0004_article_summaries.sql',
        '0005_topic_article_rankings.sql',
        '0006_llm_usage.sql',
        '0007_all_llm_usage_stages.sql',
        '0008_last_article_ranking_at.sql',
        '0009_user_event_reads.sql',
        '0010_article_ranking_scores.sql',
        '0011_topic_min_article_score.sql',
        '0012_polite_hulk.sql',
        '0013_left_captain_britain.sql',
        '0014_strong_hellcat.sql',
        '0015_zero_article_ranking_score.sql',
        '0016_article_ranking_metadata.sql',
      ]) {
        await pool.query(
          readFileSync(
            path.join(__dirname, '../drizzle', migrationName),
            'utf8',
          ).replaceAll('"public".', `"${schema}".`),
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
          'TRUNCATE users,topics,search_queries,articles,events,google_news_link_cache,llm_usage CASCADE',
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
        'feed respects identity, latest saved decisions and subscription preferences',
        async () => {
          await reset();
          const [alice, bob] = (
            await pool.query(
              "INSERT INTO users(auth_issuer,auth_subject,summary_length) VALUES ('feed-test','alice','short'),('feed-test','bob','standard') RETURNING id",
            )
          ).rows;
          const normal = await addTopic('normal', false);
          const critical = await addTopic('critical', false);
          const other = await addTopic('other user', false);
          await pool.query(
            'INSERT INTO user_topics(user_id,topic_id,critical_only) VALUES ($1,$2,false),($1,$3,true),($4,$5,false)',
            [alice.id, normal, critical, bob.id, other],
          );
          const addEvent = async (title, day) =>
            (
              await pool.query(
                "INSERT INTO events(title,facts,summary_short,summary_standard,summary_version,first_seen_at,last_material_update_at) VALUES ($1,'{}',$2,$3,1,$4,$4) RETURNING id",
                [
                  title,
                  'Short ' + title,
                  'Standard ' + title,
                  new Date(Date.UTC(2026, 0, day)),
                ],
              )
            ).rows[0].id;
          const [older, newer, excluded, stale] = await Promise.all([
            addEvent('older', 1),
            addEvent('newer', 2),
            addEvent('excluded', 3),
            addEvent('stale', 4),
          ]);
          await pool.query(
            'INSERT INTO topic_events(topic_id,criteria_version,event_id,event_version,is_match,is_critical) VALUES ($1,1,$4,1,true,false),($2,1,$4,1,true,true),($2,1,$5,1,true,true),($2,1,$6,1,true,false),($1,1,$6,1,false,false),($3,1,$6,1,true,false),($1,1,$7,1,true,false)',
            [normal, critical, other, older, newer, excluded, stale],
          );
          await pool.query(
            "UPDATE events SET news_type='new_information' WHERE id=$1",
            [newer],
          );
          await pool.query(
            'UPDATE events SET version=2, summary_version=2 WHERE id=$1',
            [stale],
          );
          await pool.query(
            "WITH source AS (INSERT INTO articles(canonical_url,title) VALUES ('https://publisher.example/source','Source') RETURNING id) INSERT INTO event_articles(event_id,article_id) SELECT $1,id FROM source",
            [older],
          );
          class FeedTestModule {}
          Module({
            controllers: [FeedController],
            providers: [
              AuthGuard,
              {
                provide: EventsRepository,
                useValue: new EventsRepository(
                  { db: drizzle(pool) },
                  new ConfigService(),
                ),
              },
              {
                provide: Authenticator,
                useValue: {
                  async authenticate(context) {
                    const token = context.switchToHttp().getRequest()
                      .headers.authorization;
                    if (!['Bearer alice', 'Bearer bob'].includes(token))
                      throw new UnauthorizedException();
                    return { iss: 'feed-test', sub: token.slice(7) };
                  },
                },
              },
            ],
          })(FeedTestModule);
          const app = await NestFactory.create(FeedTestModule, {
            logger: false,
            abortOnError: false,
          });
          try {
            await app.init();
            const feed = (token, topicId, sort) => {
              const params = new URLSearchParams();
              if (topicId !== undefined) params.set('topicId', topicId);
              if (sort !== undefined) params.set('sort', sort);
              return request(
                app,
                'GET',
                '/users/me/feed?' + params,
                undefined,
                token ? { authorization: 'Bearer ' + token } : {},
              );
            };
            assert.equal((await feed()).status, 401);
            const aliceFeed = await feed('alice');
            assert.equal(aliceFeed.status, 200);
            assert.equal(aliceFeed.body[0].summaryShort, 'Short newer');
            assert.equal(aliceFeed.body[0].newsType, 'new_information');
            assert.equal(aliceFeed.body[1].newsType, null);
            assert.equal(aliceFeed.body[0].summaryStandard, 'Standard newer');
            assert.deepEqual(
              aliceFeed.body.map(({ id, summary, topics }) => ({
                id,
                summary,
                topics,
              })),
              [
                { id: newer, summary: 'Short newer', topics: ['critical'] },
                {
                  id: older,
                  summary: 'Short older',
                  topics: ['critical', 'normal'],
                },
              ],
            );
            assert.deepEqual(aliceFeed.body[0].articles, []);
            assert.deepEqual(
              aliceFeed.body[1].articles.map(
                ({ canonicalUrl }) => canonicalUrl,
              ),
              ['https://publisher.example/source'],
            );
            const [bobEvent] = (await feed('bob')).body;
            assert.equal(bobEvent.summary, 'Standard excluded');
            assert.deepEqual(bobEvent.topics, ['other user']);
            const sidebar = async (token) =>
              (
                await request(app, 'GET', '/users/me/feed/sidebar', undefined, {
                  authorization: 'Bearer ' + token,
                })
              ).body;
            const defaultSidebar = await sidebar('alice');
            assert.equal(defaultSidebar.userId, alice.id);
            assert.deepEqual(
              defaultSidebar.events.map(
                ({ notificationTitle }) => notificationTitle,
              ),
              [null, null],
            );
            await pool.query(
              'UPDATE user_topics SET notifications_enabled=true WHERE user_id=$1 AND topic_id=$2',
              [alice.id, normal],
            );
            const enabledSidebar = await sidebar('alice');
            assert.deepEqual(
              new Map(
                enabledSidebar.events.map(({ id, notificationTitle }) => [
                  id,
                  notificationTitle,
                ]),
              ),
              new Map([
                [older, 'Short older'],
                [newer, null],
              ]),
            );
            assert.deepEqual(
              enabledSidebar.events.find(({ id }) => id === older)
                .notificationTopics,
              ['normal'],
            );
            await pool.query(
              'UPDATE user_topics SET notifications_enabled=true WHERE user_id=$1 AND topic_id=$2',
              [alice.id, critical],
            );
            const bothEnabled = await sidebar('alice');
            assert.deepEqual(
              new Map(
                bothEnabled.events.map(({ id, notificationTitle }) => [
                  id,
                  notificationTitle,
                ]),
              ),
              new Map([
                [older, 'Short older'],
                [newer, 'Short newer'],
              ]),
            );
            assert.deepEqual(
              bothEnabled.events.find(({ id }) => id === older)
                .notificationTopics,
              ['critical', 'normal'],
            );
            assert.equal(bothEnabled.events.length, 2);
            const bobSidebar = await sidebar('bob');
            assert.equal(bobSidebar.userId, bob.id);
            assert.deepEqual(
              bobSidebar.events.map(
                ({ notificationTitle }) => notificationTitle,
              ),
              [null],
            );
            await pool.query(
              'INSERT INTO user_event_reads(user_id,event_id) VALUES ($1,$2)',
              [alice.id, older],
            );
            assert.equal(
              (await sidebar('alice')).events.find(({ id }) => id === older)
                .notificationTitle,
              null,
            );
            await pool.query(
              'DELETE FROM user_event_reads WHERE user_id=$1 AND event_id=$2',
              [alice.id, older],
            );
            const filtered = await feed('alice', normal);
            assert.equal(filtered.status, 200);
            assert.deepEqual(filtered.body, [aliceFeed.body[1]]);
            // A later topic match must not move an older event up the feed.
            await pool.query(
              "UPDATE topic_events SET matched_at = CASE WHEN event_id = $1 AND topic_id = $3 THEN '2026-01-03T00:00:00Z'::timestamptz WHEN event_id = $2 THEN '2026-01-02T00:00:00Z'::timestamptz ELSE '2026-01-03T00:00:00Z'::timestamptz END",
              [older, newer, normal],
            );
            assert.deepEqual(
              (await feed('alice')).body.map(({ id }) => id),
              [newer, older],
            );
            assert.deepEqual(
              (await feed('alice', critical)).body.map(({ id }) => id),
              [newer, older],
            );
            const page = async (cursor, sort) => {
              const params = new URLSearchParams({ limit: '1' });
              if (sort) params.set('sort', sort);
              if (cursor) params.set('cursor', cursor);
              const response = await request(
                app,
                'GET',
                '/users/me/feed/page?' + params,
                undefined,
                { authorization: 'Bearer alice' },
              );
              assert.equal(response.status, 200);
              return response.body;
            };
            const firstPage = await page();
            assert.deepEqual(
              firstPage.events.map(({ id }) => id),
              [newer],
            );
            assert.ok(firstPage.nextCursor);
            await pool.query(
              "UPDATE events SET last_material_update_at = '2026-01-05T00:00:00Z' WHERE id = $1",
              [newer],
            );
            const secondPage = await page(firstPage.nextCursor);
            assert.deepEqual(
              secondPage.events.map(({ id }) => id),
              [older],
            );
            assert.equal(secondPage.nextCursor, null);
            assert.equal(firstPage.events[0].newsType, 'new_information');
            assert.deepEqual((await feed('alice', other)).body, []);
            assert.deepEqual((await feed('alice', randomUUID())).body, []);
            assert.equal((await feed('alice', 'invalid')).status, 400);
            assert.equal(
              (await feed('alice', undefined, 'invalid')).status,
              400,
            );
            await pool.query(
              "UPDATE articles SET published_at='2026-01-01T00:00:00Z' WHERE canonical_url='https://publisher.example/source'",
            );
            assert.deepEqual(
              (await feed('alice', critical, 'publishedAt')).body.map(
                ({ id }) => id,
              ),
              [older, newer],
            );
            await pool.query(
              "WITH source AS (INSERT INTO articles(canonical_url,title,published_at) VALUES ('https://publisher.example/new','New','2026-01-03T00:00:00Z') RETURNING id) INSERT INTO event_articles(event_id,article_id) SELECT $1,id FROM source",
              [newer],
            );
            await pool.query(
              "WITH source AS (INSERT INTO articles(canonical_url,title) VALUES ('https://publisher.example/undated','Undated') RETURNING id) INSERT INTO event_articles(event_id,article_id) SELECT $1,id FROM source",
              [older],
            );
            assert.deepEqual(
              (await feed('alice', critical, 'publishedAt')).body.map(
                ({ id }) => id,
              ),
              [newer, older],
            );
            assert.deepEqual(
              (await feed('alice', critical, 'articleCount')).body.map(
                ({ id }) => id,
              ),
              [older, newer],
            );
            for (const [sort, expected] of [
              ['publishedAt', [newer, older]],
              ['articleCount', [older, newer]],
            ]) {
              const first = await page(undefined, sort);
              const second = await page(first.nextCursor, sort);
              assert.deepEqual(
                [...first.events, ...second.events].map(({ id }) => id),
                expected,
              );
              assert.equal(second.nextCursor, null);
            }
            await pool.query(
              "UPDATE events SET version=2, summary_version=2, last_material_update_at='2026-01-04T00:00:00Z' WHERE id=$1",
              [older],
            );
            await pool.query(
              "INSERT INTO topic_events(topic_id,criteria_version,event_id,event_version,is_match,matched_at) VALUES ($1,1,$2,2,true,'2026-01-04T00:00:00Z')",
              [normal, older],
            );
            assert.deepEqual(
              (await feed('alice')).body.map(({ id }) => id),
              [newer, older],
            );
            await pool.query(
              'UPDATE topics SET criteria_version=2 WHERE id=$1',
              [other],
            );
            assert.deepEqual((await feed('bob')).body, [bobEvent]);
            await pool.query(
              'INSERT INTO topic_events(topic_id,criteria_version,event_id,event_version,is_match) VALUES ($1,2,$2,1,false)',
              [other, excluded],
            );
            await pool.query(
              'UPDATE topics SET criteria_version=3 WHERE id=$1',
              [other],
            );
            assert.deepEqual((await feed('bob')).body, []);
          } finally {
            await app.close();
          }
        },
      );

      await t.test(
        'topic matching deduplicates candidate paths and only reevaluates new event versions',
        async () => {
          await reset();
          const firstTopic = await addTopic('first matching topic');
          const secondTopic = await addTopic('second matching topic');
          await addTopic('unrelated topic');
          const firstQuery = await addQuery('match-first');
          const secondQuery = await addQuery('match-second');
          await link(firstQuery, firstTopic);
          await link(secondQuery, firstTopic);
          await link(secondQuery, secondTopic);
          const worker = newWorker();
          await worker.runOnce();
          await worker.beforeApplicationShutdown();
          const { id: articleId } = (
            await pool.query('SELECT id FROM articles')
          ).rows[0];
          const { id: eventId } = (
            await pool.query(
              "INSERT INTO events(title,facts,summary_short,summary_standard,summary_version) VALUES ('event','{}','Short','Standard',1) RETURNING id",
            )
          ).rows[0];
          await pool.query(
            'INSERT INTO event_articles(event_id,article_id) VALUES ($1,$2)',
            [eventId, articleId],
          );
          const repository = new TopicEventRepository({ db: drizzle(pool) });
          const firstPage = await repository.findPending(1);
          const secondPage = await repository.findPending(10, firstPage[0]);
          const candidates = [...firstPage, ...secondPage];
          assert.deepEqual(
            new Set(candidates.map(({ topicId }) => topicId)),
            new Set([firstTopic, secondTopic]),
          );
          assert.equal(candidates.length, 2);
          const signal = new AbortController().signal;
          let calls = 0;
          const matcher = new TopicEventMatcher(settings, {
            async complete(request) {
              assert.equal(request.responseFormat, 'json_object');
              assert.equal(request.reasoningEffort, 'none');
              assert.equal(request.signal, signal);
              assert.deepEqual(JSON.parse(request.messages[1].content), {
                event: { summary: 'Standard' },
                matchCriteria: {},
              });
              return { content: JSON.stringify({ isMatch: calls++ === 0 }) };
            },
          });
          for (const candidate of candidates) {
            const result = await matcher.match(
              candidate.summaryStandard,
              candidate.matchCriteria,
              signal,
            );
            assert.equal(
              await repository.save(candidate, result.isMatch),
              true,
            );
            assert.equal(
              await repository.save(candidate, !result.isMatch),
              false,
            );
          }
          assert.equal(calls, 2);
          assert.deepEqual(await repository.findPending(10), []);
          assert.deepEqual(
            (
              await pool.query(
                'SELECT is_match, is_critical FROM topic_events ORDER BY is_match',
              )
            ).rows,
            [
              { is_match: false, is_critical: false },
              { is_match: true, is_critical: false },
            ],
          );
          await pool.query('UPDATE topics SET criteria_version=2 WHERE id=$1', [
            firstTopic,
          ]);
          assert.deepEqual(await repository.findPending(10), []);
          assert.equal(
            await repository.save(
              {
                ...candidates.find(({ topicId }) => topicId === firstTopic),
                criteriaVersion: 2,
              },
              true,
            ),
            false,
          );
          await pool.query('UPDATE events SET version=2 WHERE id=$1', [
            eventId,
          ]);
          assert.deepEqual(await repository.findPending(10), []);
          assert.equal(await repository.save(candidates[0], true), false);
          await pool.query('UPDATE events SET summary_version=2 WHERE id=$1', [
            eventId,
          ]);
          const updated = await repository.findPending(10);
          assert.equal(updated.length, 2);
          assert.ok(updated.every(({ eventVersion }) => eventVersion === 2));
          assert.equal(
            updated.find(({ topicId }) => topicId === firstTopic)
              .criteriaVersion,
            2,
          );
        },
      );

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
          const status = new WorkerStatusController(
            { db: drizzle(pool) },
            new ConfigService(),
          );
          const readRssStatus = async () =>
            (await status.status({ iss: 'test', sub: 'diagnostics' })).rss;
          const paused = await readRssStatus();
          const google = paused.find((row) => row.source === 'google_news_rss');
          assert.equal(google.rateLimited, true);
          assert.equal(google.pausedUntil, failed.next_poll_at.toISOString());
          assert.equal(
            paused.find((row) => row.source === 'another_source').rateLimited,
            false,
          );
          await pool.query(
            "UPDATE search_queries SET next_poll_at = now() - interval '1 second' WHERE id = $1",
            [limited],
          );
          const expired = (await readRssStatus()).find(
            (row) => row.source === 'google_news_rss',
          );
          assert.equal(expired.rateLimited, false);
          assert.equal(expired.pausedUntil, null);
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
        'RSS batches are ranked as soon as they arrive, including during an active ranking',
        async () => {
          await reset();
          const topic = await addTopic('streaming');
          await pool.query(
            'UPDATE topics SET criteria_version = 3 WHERE id = $1',
            [topic],
          );
          const firstQuery = await addQuery('first-batch');
          const secondQuery = await addQuery('second-batch');
          await link(firstQuery, topic);
          await link(secondQuery, topic);
          const ranking = new RankingService(
            new ConfigService({ ROUTERAI_API_KEY: 'test' }),
            { db: drizzle(pool) },
          );
          const queries = await repository.findDue(10, ['google_news_rss']);
          const save = (id, title) =>
            repository.saveSuccess(
              queries.find((query) => query.id === id),
              {
                articles: [
                  {
                    canonicalUrl: 'https://example/' + title,
                    title,
                    publishedAt: new Date(Date.now() - 1000),
                    publisher: 'Publisher',
                  },
                ],
                httpStatus: 200,
              },
              3600000,
            );
          const batches = [];
          let release;
          let started;
          const entered = new Promise((resolve) => {
            started = resolve;
          });
          ranking.client = {
            complete: async ({ messages }) => {
              const headlines = JSON.parse(
                messages[0].content.match(/Headlines: (.+)$/)[1],
              );
              batches.push(headlines.map((item) => item.title));
              if (batches.length === 1) {
                started();
                await new Promise((resolve) => {
                  release = resolve;
                });
              }
              return {
                content: JSON.stringify(
                  headlines.map(({ id }) => ({ id, score: 8 })),
                ),
              };
            },
          };
          assert.equal(await ranking.rankNextTopic(), false);
          await save(firstQuery, 'first');
          const running = ranking.rankNextTopic();
          try {
            await entered;
            // RSS commits while ranking holds the topic lock and waits for the LLM.
            await save(secondQuery, 'second');
            assert.equal(await ranking.rankNextTopic(), false);
          } finally {
            release?.();
            await running;
          }
          assert.equal(await ranking.rankNextTopic(), true);
          assert.equal(await ranking.rankNextTopic(), false);
          assert.deepEqual(batches, [['first'], ['second']]);
          const { rows } = await pool.query(
            'SELECT source, criteria_version, scored_at, selected FROM topic_article_rankings WHERE topic_id = $1',
            [topic],
          );
          assert.equal(rows.length, 2);
          for (const row of rows) {
            assert.equal(row.source, 'llm');
            assert.equal(row.criteria_version, 3);
            assert.ok(row.scored_at instanceof Date);
            assert.equal(row.selected, true);
          }
        },
      );

      await t.test(
        'rankings combine queries and gate article and topic processing',
        async () => {
          await reset();
          const first = await addTopic('first');
          const second = await addTopic('second');
          const matchCriteria = {
            description: 'Significant developments in the first topic',
            required: ['A concrete development'],
            significance: ['A major change within the topic'],
            exclude: ['Routine speculation'],
          };
          await pool.query(
            'UPDATE topics SET match_criteria = $1, min_article_score = 1 WHERE id = $2',
            [matchCriteria, first],
          );
          const query = await addQuery(
            'already-polled',
            'google_news_rss',
            '2099-01-01',
          );
          const otherQuery = await addQuery('due-now');
          await link(query, first);
          await link(otherQuery, first);
          await link(query, second);
          const [{ id: selected }, { id: rejected }] = (
            await pool.query(`
          INSERT INTO articles (canonical_url, title, publisher, published_at)
          VALUES ('https://example/selected','Selected','Publisher',now()),
            ('https://example/rejected','Rejected','Publisher',now()),
            ('https://example/stale','Stale','Publisher',now() - interval '2 days')
          RETURNING id
        `)
          ).rows;
          await pool.query(
            'INSERT INTO query_articles (search_query_id, article_id) SELECT $1,id FROM articles',
            [query],
          );
          await pool.query(
            'INSERT INTO query_articles (search_query_id, article_id) VALUES ($1,$2)',
            [otherQuery, selected],
          );

          await pool.query(
            'INSERT INTO topic_article_rankings (topic_id, article_id, selected) VALUES ($1,$2,true), ($1,$3,false)',
            [first, rejected, selected],
          );

          const database = { db: drizzle(pool) };
          const processing = new ArticleProcessingRepository(database);
          const matching = new TopicEventRepository(database);
          const ranking = new RankingService(
            new ConfigService({ ROUTERAI_API_KEY: 'test' }),
            database,
          );
          const requests = [];
          let rejectSecondResponse = true;
          const from = new Date();
          ranking.client = {
            complete: async ({ messages, reasoningEffort }) => {
              assert.equal(reasoningEffort, 'none');
              const [, topic, criteria, input] = messages[0].content.match(
                /\nTopic: ([^\n]+)\nMatching criteria: (.+)\nHeadlines: (.+)$/,
              );
              const headlines = JSON.parse(input);
              requests.push({
                topic,
                matchCriteria: JSON.parse(criteria),
                headlines,
              });
              const scores = headlines.map(({ id, title }) => ({
                id,
                score: title === 'Selected' ? 6 : 0,
              }));
              return {
                model: 'test-model',
                usage: {
                  prompt_tokens: 10,
                  completion_tokens: 2,
                  total_tokens: 12,
                },
                content: JSON.stringify(
                  topic === 'second' && rejectSecondResponse
                    ? scores.slice(0, 1)
                    : scores,
                ),
              };
            },
          };

          assert.deepEqual(await processing.claim(10, 300000, true), []);
          assert.deepEqual(
            await Promise.all([
              ranking.rankNextTopic(),
              ranking.rankNextTopic(),
            ]),
            [true, true],
          );
          assert.deepEqual(requests.map(({ topic }) => topic).sort(), [
            'first',
            'second',
          ]);
          assert.equal(await ranking.rankNextTopic(), false);
          for (const request of requests) {
            assert.deepEqual(
              request.matchCriteria,
              request.topic === 'first' ? matchCriteria : {},
            );
            const titles =
              selected < rejected
                ? ['Selected', 'Rejected']
                : ['Rejected', 'Selected'];
            assert.deepEqual(
              request.headlines,
              titles.map((title, index) => ({ id: `a${index + 1}`, title })),
            );
          }

          const claims = await processing.claim(10, 300000, true);
          assert.deepEqual(
            claims.map(({ id }) => id),
            [selected],
          );
          await processing.complete(claims[0], {
            extractedText: 'Body',
            summaryShort: 'Short',
            summaryStandard: 'Standard summary',
            eventTitle: 'Event',
            occurredAt: null,
            newsType: 'current_event',
            embedding: Array(1024).fill(1),
          });
          assert.deepEqual(
            (await matching.findPending(10, undefined, true)).map(
              ({ topicId }) => topicId,
            ),
            [first],
          );
          assert.equal((await matching.findPending(10)).length, 2);

          const [[firstUser], [secondUser]] = await Promise.all(
            [first, second].map(
              async (topicId) =>
                (
                  await pool.query(
                    'SELECT auth_issuer AS iss, auth_subject AS sub FROM users JOIN user_topics ON users.id = user_topics.user_id WHERE topic_id = $1',
                    [topicId],
                  )
                ).rows,
            ),
          );
          const status = new WorkerStatusController(
            database,
            new ConfigService({ RSS_ARTICLE_RANKING_ENABLED: 'true' }),
          );
          const topicsRepository = new TopicsRepository(database);
          const feed = new EventsRepository(
            database,
            new ConfigService({ RSS_ARTICLE_RANKING_ENABLED: 'true' }),
          );
          const [candidate] = await matching.findPending(10, undefined, true);
          assert.equal(await matching.save(candidate, true), true);
          assert.equal((await feed.listFeed(firstUser)).length, 1);
          await topicsRepository.updateSettings(firstUser, first, {
            minArticleScore: 7,
          });
          assert.equal((await feed.listFeed(firstUser)).length, 0);
          await topicsRepository.updateSettings(firstUser, first, {
            minArticleScore: 1,
          });
          assert.equal((await feed.listFeed(firstUser)).length, 1);
          assert.deepEqual(await processing.claim(10, 300000, true), []);
          await pool.query('DELETE FROM topic_events WHERE topic_id = $1', [
            first,
          ]);

          const firstRanking = (await status.status(firstUser)).ranking;
          assert.equal(firstRanking.enabled, true);
          assert.deepEqual(
            firstRanking.topics.map(({ topicId }) => topicId),
            [first],
          );
          const [firstTopic] = firstRanking.topics;
          assert.ok(firstTopic.lastRankedAt instanceof Date);
          assert.equal(firstTopic.rankingRetryAt, null);
          const [secondTopic] = (await status.status(secondUser)).ranking
            .topics;
          assert.equal(secondTopic.lastRankedAt, null);
          assert.ok(secondTopic.rankingRetryAt instanceof Date);
          assert.ok(secondTopic.rankingRetryAt.getTime() > Date.now());

          rejectSecondResponse = false;
          await topicsRepository.updateSettings(secondUser, second, {
            minArticleScore: 7,
          });
          await pool.query(
            'UPDATE topics SET ranking_retry_at = now() WHERE id = $1',
            [second],
          );
          assert.equal(await ranking.rankNextTopic(), true);
          assert.equal(await ranking.rankNextTopic(), false);
          assert.deepEqual(
            requests.slice(2).map(({ topic }) => topic),
            ['second'],
          );
          assert.deepEqual(await processing.claim(10, 300000, true), []);
          assert.deepEqual(
            (await matching.findPending(10, undefined, true)).map(
              ({ topicId }) => topicId,
            ),
            [first],
          );
          await topicsRepository.updateSettings(secondUser, second, {
            minArticleScore: 6,
          });
          assert.equal(
            (await matching.findPending(10, undefined, true)).length,
            2,
          );

          assert.deepEqual(
            await Promise.all([
              ranking.rankNextTopic(),
              ranking.rankNextTopic(),
            ]),
            [false, false],
          );
          assert.equal(requests.length, 3);
          assert.equal(
            (await status.status(secondUser)).ranking.topics[0].rankingRetryAt,
            null,
          );
          const summarizer = new ArticleEventSummarizer(
            new ConfigService({ ROUTERAI_API_KEY: 'test' }),
            {
              completeJson: async () => ({
                short: 'Short',
                standard: 'Standard',
                occurredOn: null,
                newsType: 'current_event',
              }),
            },
            database,
          );
          await summarizer.summarize({ title: 'Headline', body: 'Body' });

          const modelConfig = new ConfigService({ ROUTERAI_API_KEY: 'test' });
          const metadata = {
            model: 'test-model',
            usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 },
          };
          await new RouterAiTopicQueryGenerator(
            modelConfig,
            {
              completeJson: async (_request, onCompletion) => {
                onCompletion(metadata);
                return {};
              },
            },
            database,
          ).generate('New topic');
          const articleMatcher = new ArticleEventMatcher(
            modelConfig,
            {
              complete: async () => ({ ...metadata, content: 'null' }),
            },
            database,
          );
          await articleMatcher.match('Summary', []);
          await articleMatcher.match('Summary', [
            { id: 'existing', summaryStandard: 'Event' },
          ]);
          await new TopicEventMatcher(
            modelConfig,
            {
              complete: async () => ({
                ...metadata,
                content: '{"isMatch":true}',
              }),
            },
            database,
          ).match('Summary', {}, new AbortController().signal);
          await new ArticleSummaryEmbedder(
            modelConfig,
            {
              embed: async (_request, onCompletion) => {
                onCompletion({
                  model: 'embed-model',
                  usage: { prompt_tokens: 7, total_tokens: 7 },
                });
                return [1];
              },
            },
            database,
          ).embed('Summary');

          const disabledStatus = new WorkerStatusController(
            database,
            new ConfigService(),
          );
          const disabledRanking = (await disabledStatus.status(firstUser))
            .ranking;
          assert.equal(disabledRanking.enabled, false);
          assert.equal(disabledRanking.topics[0].rankingRetryAt, null);
          assert.deepEqual(
            disabledRanking.topics[0].lastRankedAt,
            firstTopic.lastRankedAt,
          );
          const to = new Date(Date.now() + 1000).toISOString();
          await pool.query(
            "INSERT INTO llm_usage (requested_at, stage, total_tokens) VALUES ($1,'ranking',999),($2,'ranking',999)",
            [new Date(from.getTime() - 1), to],
          );
          const { llmUsage } = await status.status(
            firstUser,
            from.toISOString(),
            to,
          );
          assert.deepEqual(llmUsage.total, {
            calls: 8,
            callsWithoutUsage: 1,
            promptTokens: 49,
            completionTokens: 9,
            totalTokens: 58,
          });
          assert.equal(llmUsage.byStage.ranking.totalTokens, 36);
          assert.equal(llmUsage.byStage.summarization.totalTokens, null);
          for (const stage of [
            'topic_generation',
            'article_event_matching',
            'topic_event_matching',
          ]) {
            assert.equal(llmUsage.byStage[stage].calls, 1);
            assert.equal(llmUsage.byStage[stage].totalTokens, 5);
          }
          assert.equal(llmUsage.byStage.embedding.totalTokens, 7);
          assert.equal(llmUsage.byStage.embedding.completionTokens, null);
          assert.equal((await status.status(firstUser)).llmUsage, undefined);
          await assert.rejects(
            () => status.status(firstUser, from.toISOString()),
            {
              status: 400,
            },
          );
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
