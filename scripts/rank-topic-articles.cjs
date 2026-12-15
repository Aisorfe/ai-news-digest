require('reflect-metadata');
const { readFileSync } = require('node:fs');
const { Logger } = require('@nestjs/common');
const { drizzle } = require('drizzle-orm/node-postgres');
const { ConfigService } = require('@nestjs/config');
const { Client } = require('pg');
const {
  ArticleSummaryEmbedder,
} = require('../dist/rss-worker/article-processing/article-summary.embedder');

function cosine(a, b) {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] ** 2;
    normB += b[i] ** 2;
  }
  return normA && normB ? dot / Math.sqrt(normA * normB) : null;
}

async function main() {
  const [topic, textPath, field = 'summary'] = process.argv.slice(2);
  if (!topic || !textPath || !['summary', 'title'].includes(field)) {
    throw new Error(
      'Usage: pnpm topic:rank-articles "Topic name" reference.txt [summary|title]',
    );
  }
  process.loadEnvFile('.env');
  const text = readFileSync(textPath, 'utf8').trim();
  if (!text) throw new Error('Reference text is empty');
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');

  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    const { rows } = await db.query(
      `SELECT DISTINCT a.id, a.title, a.canonical_url AS url, a.summary_standard AS summary
       FROM topics t
       JOIN topic_search_queries tsq ON tsq.topic_id = t.id
       JOIN query_articles qa ON qa.search_query_id = tsq.search_query_id
       JOIN articles a ON a.id = qa.article_id
       WHERE lower(t.topic_text) = lower($1)
       ORDER BY a.id`,
      [topic],
    );
    const articles = rows;
    if (!articles.length) throw new Error('No articles found for this topic');

    Logger.overrideLogger(['error', 'warn']);
    const embedder = new ArticleSummaryEmbedder(
      new ConfigService(),
      undefined,
      {
        db: drizzle(db),
      },
    );
    const embedding = await embedder.embed(text);
    const results = [];
    let failed = false;
    for (const { id, title, url, summary } of articles) {
      const article = {
        id,
        title,
        url,
        ...(field === 'summary' && { summary }),
      };
      const input =
        field === 'title' ? (title === url ? null : title) : summary;
      if (!input?.trim()) {
        results.push({ ...article, similarity: null, status: `no_${field}` });
        continue;
      }
      try {
        const similarity = cosine(embedding, await embedder.embed(input));
        results.push({
          ...article,
          similarity,
          status: similarity === null ? 'zero_vector' : 'scored',
        });
      } catch (error) {
        failed = true;
        results.push({
          ...article,
          similarity: null,
          status: 'embedding_failed',
        });
        console.error(`Embedding failed for article ${id}: ${error.message}`);
      }
    }

    results.sort(
      (a, b) => (b.similarity ?? -Infinity) - (a.similarity ?? -Infinity),
    );
    console.log(
      JSON.stringify(
        { topic, field, model: embedder.model, embedding, articles: results },
        null,
        2,
      ),
    );
    if (failed) process.exitCode = 1;
  } finally {
    await db.end();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
