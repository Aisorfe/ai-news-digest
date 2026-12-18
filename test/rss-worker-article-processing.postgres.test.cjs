require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const { drizzle } = require('drizzle-orm/node-postgres');
const {
  ArticleProcessingRepository,
} = require('../dist/rss-worker/article-processing/article-processing.repository');
const {
  EventSimilarityRepository,
} = require('../dist/rss-worker/article-processing/event-similarity.repository');

const denied = (error) =>
  ['EPERM', 'EACCES'].includes(error.code) || error.errors?.some(denied);

test(
  'article claims are exclusive and stale attempts cannot overwrite a new lease',
  {
    skip:
      !process.env.TEST_DATABASE_URL &&
      'Set TEST_DATABASE_URL to a test PostgreSQL database',
  },
  async (t) => {
    const admin = new Pool({
      connectionString: process.env.TEST_DATABASE_URL,
      connectionTimeoutMillis: 3000,
    });
    const schema = `article_test_${randomUUID().replaceAll('-', '')}`;
    let pool;
    let created = false;
    try {
      try {
        await admin.query('SELECT 1');
      } catch (error) {
        if (denied(error)) {
          t.skip('Sandbox denies PostgreSQL connections');
          return;
        }
        throw error;
      }
      await admin.query(`CREATE SCHEMA "${schema}"`);
      created = true;
      pool = new Pool({
        connectionString: process.env.TEST_DATABASE_URL,
        connectionTimeoutMillis: 3000,
        max: 4,
        options: `-c search_path=${schema},public`,
      });
      await pool.query(`
        CREATE TABLE articles (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          canonical_url text NOT NULL UNIQUE,
          title text NOT NULL,
          publisher text,
          published_at timestamptz,
          extracted_text text,
          llm_summary text,
          structured_content jsonb,
          processing_status text NOT NULL DEFAULT 'pending',
          last_error text,
          first_seen_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now()
        )
      `);
      await pool.query(`
        CREATE TABLE events (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          title text NOT NULL,
          facts jsonb NOT NULL,
          summary_short text,
          summary_standard text,
          summary_version integer,
          version integer NOT NULL DEFAULT 1,
          occurred_at timestamptz,
          embedding vector
        )
      `);
      await pool.query(`
        CREATE TABLE event_articles (
          event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
          article_id uuid NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
          linked_at timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY (event_id, article_id)
        )
      `);
      await pool.query(
        "INSERT INTO articles(canonical_url,title) VALUES ('https://example/a','a'),('https://example/b','b'),('https://example/c','c')",
      );
      await pool.query(
        "UPDATE articles SET llm_summary = 'Legacy summary' WHERE canonical_url = 'https://example/a'",
      );
      await pool.query(
        readFileSync(
          path.join(__dirname, '../drizzle/0004_article_summaries.sql'),
          'utf8',
        ),
      );
      await pool.query(
        readFileSync(
          path.join(__dirname, '../drizzle/0012_polite_hulk.sql'),
          'utf8',
        ),
      );
      assert.deepEqual(
        (
          await pool.query(
            "SELECT summary_standard, summary_short FROM articles WHERE canonical_url = 'https://example/a'",
          )
        ).rows[0],
        { summary_standard: 'Legacy summary', summary_short: null },
      );
      const repository = new ArticleProcessingRepository({ db: drizzle(pool) });
      const fixtureEventId = (
        await pool.query(
          "INSERT INTO events(title,facts,summary_short,summary_standard,summary_version) VALUES ('fixture','{}','Fixture.','Fixture.',1) RETURNING id",
        )
      ).rows[0].id;
      const [left, right] = await Promise.all([
        repository.claim(2, 300000),
        repository.claim(2, 300000),
      ]);
      const all = [...left, ...right];
      assert.equal(all.length, 3);
      assert.equal(new Set(all.map(({ id }) => id)).size, 3);
      assert.deepEqual(await repository.claim(2, 300000), []);

      const oldAttempt = all[0];
      await pool.query(
        "UPDATE articles SET updated_at=now()-interval '10 minutes' WHERE id=$1",
        [oldAttempt.id],
      );
      const [newAttempt] = await repository.claim(1, 1000);
      assert.equal(newAttempt.id, oldAttempt.id);
      assert.notEqual(newAttempt.leaseToken, oldAttempt.leaseToken);
      assert.equal(
        (
          await repository.complete(
            oldAttempt,
            {
              extractedText: 'old',
              summaryStandard: 'Old summary',
              eventTitle: 'Old',
              occurredAt: null,
              newsType: 'current_event',
              summaryShort: 'Old summary.',
              embedding: Array(1024).fill(0),
            },
            fixtureEventId,
          )
        ).saved,
        false,
      );
      assert.deepEqual(
        await repository.complete(
          newAttempt,
          {
            extractedText: 'new',
            summaryStandard: 'New summary',
            eventTitle: 'New',
            occurredAt: null,
            newsType: 'current_event',
            summaryShort: 'New summary.',
            embedding: Array(1024).fill(0),
          },
          fixtureEventId,
        ),
        {
          saved: true,
          eventId: fixtureEventId,
          eventCreated: false,
        },
      );
      const row = (
        await pool.query(
          'SELECT processing_status,extracted_text,summary_standard,summary_short FROM articles WHERE id=$1',
          [oldAttempt.id],
        )
      ).rows[0];
      assert.deepEqual(row, {
        processing_status: 'processed',
        extracted_text: 'new',
        summary_standard: 'New summary',
        summary_short: 'New summary.',
      });

      const same = [1, ...Array(1023).fill(0)];
      const orthogonal = [0, 1, ...Array(1022).fill(0)];
      const incompatible = [1, ...Array(4095).fill(0)];
      const eventRows = await pool.query(
        `INSERT INTO events(title,facts,embedding)
         VALUES ('same','{}',$1::vector),('orthogonal','{}',$2::vector),('other-size','{}',$3::vector)
         RETURNING id,title`,
        [
          `[${same.join(',')}]`,
          `[${orthogonal.join(',')}]`,
          `[${incompatible.join(',')}]`,
        ],
      );
      const similarity = new EventSimilarityRepository({ db: drizzle(pool) });
      const matches = await similarity.findNearest(same, 5);
      assert.deepEqual(
        matches.map(({ title }) => title),
        ['same', 'orthogonal'],
      );
      assert.equal(matches[0].similarity, 1);
      assert.equal(matches[1].similarity, 0);

      const sameEventId = eventRows.rows.find(
        ({ title }) => title === 'same',
      ).id;
      await pool.query(
        "INSERT INTO articles(canonical_url,title) VALUES ('https://example/linked','linked')",
      );
      const [linkedArticle] = await repository.claim(1, 300000);
      const linkedCompletion = await repository.complete(
        linkedArticle,
        {
          extractedText: 'text',
          summaryStandard: 'summary',
          eventTitle: 'Linked',
          occurredAt: null,
          newsType: 'current_event',
          summaryShort: 'summary',
          embedding: same,
        },
        sameEventId,
      );
      assert.deepEqual(linkedCompletion, {
        saved: true,
        eventId: sameEventId,
        eventCreated: false,
      });
      assert.deepEqual(
        (
          await pool.query(
            'SELECT event_id,article_id FROM event_articles WHERE article_id=$1',
            [linkedArticle.id],
          )
        ).rows,
        [{ event_id: sameEventId, article_id: linkedArticle.id }],
      );

      await pool.query(
        "INSERT INTO articles(canonical_url,title) VALUES ('https://example/new-event','New event title')",
      );
      const [newEventArticle] = await repository.claim(1, 300000);
      const newEventCompletion = await repository.complete(newEventArticle, {
        extractedText: 'new event text',
        summaryStandard: 'New occurrence happened. More supporting detail.',
        eventTitle: 'New event title',
        occurredAt: new Date('2026-11-02T00:00:00Z'),
        newsType: 'new_information',
        summaryShort: 'New occurrence happened.',
        embedding: same,
      });
      assert.equal(newEventCompletion.saved, true);
      assert.equal(newEventCompletion.eventCreated, true);
      assert.ok(newEventCompletion.eventId);
      assert.deepEqual(
        (
          await pool.query(
            `SELECT title,
                    facts,
                    summary_short,
                    summary_standard,
                    summary_version,
                    occurred_at,
                    news_type,
                    vector_dims(embedding) AS dimensions
             FROM events
             WHERE id=$1`,
            [newEventCompletion.eventId],
          )
        ).rows,
        [
          {
            title: 'New event title',
            facts: {},
            summary_short: 'New occurrence happened.',
            summary_standard:
              'New occurrence happened. More supporting detail.',
            summary_version: 1,
            occurred_at: new Date('2026-11-02T00:00:00Z'),
            news_type: 'new_information',
            dimensions: 1024,
          },
        ],
      );
      assert.equal(
        (
          await pool.query(
            'SELECT count(*)::integer AS count FROM event_articles WHERE event_id=$1 AND article_id=$2',
            [newEventCompletion.eventId, newEventArticle.id],
          )
        ).rows[0].count,
        1,
      );
    } finally {
      await pool?.end().catch(() => undefined);
      if (created)
        await admin
          .query(`DROP SCHEMA "${schema}" CASCADE`)
          .catch(() => undefined);
      await admin.end().catch(() => undefined);
    }
  },
);

test(
  'expireStalePending moves old pending articles to skipped without touching recent ones',
  {
    skip:
      !process.env.TEST_DATABASE_URL &&
      'Set TEST_DATABASE_URL to a test PostgreSQL database',
  },
  async (t) => {
    const admin = new Pool({
      connectionString: process.env.TEST_DATABASE_URL,
      connectionTimeoutMillis: 3000,
    });
    const schema = `article_test_${randomUUID().replaceAll('-', '')}`;
    let pool;
    let created = false;
    try {
      try {
        await admin.query('SELECT 1');
      } catch (error) {
        if (denied(error)) {
          t.skip('Sandbox denies PostgreSQL connections');
          return;
        }
        throw error;
      }
      await admin.query(`CREATE SCHEMA "${schema}"`);
      created = true;
      pool = new Pool({
        connectionString: process.env.TEST_DATABASE_URL,
        connectionTimeoutMillis: 3000,
        max: 4,
        options: `-c search_path=${schema},public`,
      });
      await pool.query(`
        CREATE TABLE articles (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          canonical_url text NOT NULL UNIQUE,
          title text NOT NULL,
          publisher text,
          published_at timestamptz,
          extracted_text text,
          llm_summary text,
          structured_content jsonb,
          processing_status text NOT NULL DEFAULT 'pending',
          last_error text,
          first_seen_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now()
        )
      `);
      await pool.query(`
        INSERT INTO articles(canonical_url,title,published_at,processing_status) VALUES
          ('https://example/old-pending','old pending', now() - interval '48 hours', 'pending'),
          ('https://example/old-null-date','old null date', NULL, 'pending'),
          ('https://example/recent-pending','recent pending', now() - interval '1 hour', 'pending'),
          ('https://example/old-processed','old processed', now() - interval '48 hours', 'processed'),
          ('https://example/old-skipped','old skipped', now() - interval '48 hours', 'skipped')
      `);
      const repository = new ArticleProcessingRepository({ db: drizzle(pool) });
      assert.equal(await repository.expireStalePending(24), 1);
      const rows = await pool.query(
        'SELECT canonical_url, processing_status, last_error FROM articles ORDER BY canonical_url',
      );
      assert.deepEqual(rows.rows, [
        {
          canonical_url: 'https://example/old-null-date',
          processing_status: 'pending',
          last_error: null,
        },
        {
          canonical_url: 'https://example/old-pending',
          processing_status: 'skipped',
          last_error: 'publication_too_old',
        },
        {
          canonical_url: 'https://example/old-processed',
          processing_status: 'processed',
          last_error: null,
        },
        {
          canonical_url: 'https://example/old-skipped',
          processing_status: 'skipped',
          last_error: null,
        },
        {
          canonical_url: 'https://example/recent-pending',
          processing_status: 'pending',
          last_error: null,
        },
      ]);
    } finally {
      await pool?.end().catch(() => undefined);
      if (created)
        await admin
          .query(`DROP SCHEMA "${schema}" CASCADE`)
          .catch(() => undefined);
      await admin.end().catch(() => undefined);
    }
  },
);
