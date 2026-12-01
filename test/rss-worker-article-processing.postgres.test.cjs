require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { drizzle } = require('drizzle-orm/node-postgres');
const {
  ArticleProcessingRepository,
} = require('../dist/rss-worker/article-processing.repository');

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
          structured_content jsonb,
          processing_status text NOT NULL DEFAULT 'pending',
          last_error text,
          first_seen_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now()
        )
      `);
      await pool.query(
        "INSERT INTO articles(canonical_url,title) VALUES ('https://example/a','a'),('https://example/b','b'),('https://example/c','c')",
      );
      const repository = new ArticleProcessingRepository({ db: drizzle(pool) });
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
        await repository.complete(oldAttempt, { extractedText: 'old' }),
        false,
      );
      assert.equal(
        await repository.complete(newAttempt, { extractedText: 'new' }),
        true,
      );
      const row = (
        await pool.query(
          'SELECT processing_status,extracted_text FROM articles WHERE id=$1',
          [oldAttempt.id],
        )
      ).rows[0];
      assert.deepEqual(row, {
        processing_status: 'processed',
        extracted_text: 'new',
      });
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
