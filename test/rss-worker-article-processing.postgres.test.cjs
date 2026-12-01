require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { drizzle } = require('drizzle-orm/node-postgres');
const {
  ArticleProcessingRepository,
} = require('../dist/rss-worker/article-processing.repository');
const {
  EventSimilarityRepository,
} = require('../dist/rss-worker/event-similarity.repository');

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
        options: `-c search_path=${schema}`,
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
              llmSummary: 'Old summary',
              eventTitle: 'Old',
              eventSummaryShort: 'Old summary.',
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
            llmSummary: 'New summary',
            eventTitle: 'New',
            eventSummaryShort: 'New summary.',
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
          'SELECT processing_status,extracted_text,llm_summary FROM articles WHERE id=$1',
          [oldAttempt.id],
        )
      ).rows[0];
      assert.deepEqual(row, {
        processing_status: 'processed',
        extracted_text: 'new',
        llm_summary: 'New summary',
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
          llmSummary: 'summary',
          eventTitle: 'Linked',
          eventSummaryShort: 'summary',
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
        llmSummary: 'New occurrence happened. More supporting detail.',
        eventTitle: 'New event title',
        eventSummaryShort: 'New occurrence happened.',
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
            occurred_at: null,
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
