const test = require('node:test');
const assert = require('node:assert/strict');
const {
  inspectHtml,
  checkUrl,
} = require('../dist/article-resolver/article-inspector');

const url = 'https://example.com/news/story';
const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
const paragraph =
  'The company announced a new research project on Monday. Its scientists described the findings and explained how the technology could change future products. Independent analysts reviewed the results and discussed the implications for customers and investors.';
const article = `<article><h1>A new research project</h1>${Array.from({ length: 10 }, () => `<p>${paragraph}</p>`).join('')}</article>`;
const inspect = (body, options = {}) =>
  inspectHtml(
    `<!doctype html><html><head><title>A new research project</title></head><body>${body}</body></html>`,
    { url, ...options },
  );

test('detects article text in HTML', () => {
  const result = inspect(article);
  assert.equal(result.classification, 'article_text_found');
  assert.equal(result.articleTextPresent, true);
  assert.equal(result.textSource, 'html');
  assert.ok(result.wordCount >= 200);
});

test('counts an article body in JSON-LD as text delivered over HTTP', () => {
  const result = inspect(
    `<div id="root"></div><script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@graph': [{ '@type': 'NewsArticle', articleBody: paragraph.repeat(10) }],
    })}</script>`,
  );
  assert.equal(result.classification, 'article_text_found');
  assert.equal(result.textSource, 'json_ld');
});

test('marks a teaser and subscription gate as a suspected paywall', () => {
  const result = inspect(
    `<article><p>${paragraph}</p><p>Subscribe to continue reading.</p></article>`,
  );
  assert.equal(result.classification, 'paywall_suspected');
  assert.equal(result.articleTextPresent, false);
});

test('subscription metadata does not hide an available article body', () => {
  const result = inspect(
    `${article}<script type="application/ld+json">${JSON.stringify({
      '@type': 'NewsArticle',
      isAccessibleForFree: false,
    })}</script>`,
  );
  assert.equal(result.articleTextPresent, true);
  assert.ok(
    result.evidence.some((value) =>
      value.includes('isAccessibleForFree=false'),
    ),
  );
});

test('identifies blocking served with HTTP 200 and with HTTP 403', () => {
  assert.equal(
    inspect('<h1>Verify you are human</h1>').classification,
    'blocked',
  );
  assert.equal(inspect('Forbidden', { status: 403 }).classification, 'blocked');
});

test('distinguishes HTTP errors and payment required', () => {
  assert.equal(
    inspect('Not found', { status: 404 }).classification,
    'http_error',
  );
  assert.equal(
    inspect('Payment required', { status: 402 }).classification,
    'paywall_suspected',
  );
});

test('flags an empty app shell as suspected dynamic loading', () => {
  const result = inspect(
    '<div id="root"></div><script src="/app.js"></script>',
  );
  assert.equal(result.classification, 'dynamic_suspected');
  assert.equal(result.articleTextPresent, false);
});

test('does not claim dynamic loading merely because scripts are present', () => {
  assert.equal(
    inspect('<p>A short excerpt.</p><script src="/analytics.js"></script>')
      .classification,
    'insufficient_text',
  );
});

test('identifies a consent gate', () => {
  assert.equal(
    inspect(
      '<h1>Before you continue</h1><p>Please accept cookies to continue.</p>',
    ).classification,
    'consent_required',
  );
});

test('does not execute scripts or treat arbitrary script strings as an article', () => {
  const result = inspect(
    `<script>throw new Error('must not run'); const text = ${JSON.stringify(paragraph.repeat(10))};</script>`,
  );
  assert.equal(result.articleTextPresent, false);
});

test('does not treat a network failure as evidence that article text is absent', async () => {
  const result = await checkUrl(url, {
    lookupImpl: publicLookup,
    fetchImpl: async () => {
      throw new Error('DNS failed');
    },
  });
  assert.equal(result.classification, 'request_failed');
  assert.equal(result.articleTextPresent, null);
});

test('handles non-HTML responses without article extraction', async () => {
  const result = await checkUrl(url, {
    lookupImpl: publicLookup,
    fetchImpl: async () =>
      new Response('{}', {
        headers: { 'content-type': 'application/json' },
      }),
  });
  assert.equal(result.classification, 'non_html');
});

test('publisher date prefers the original JSON-LD timestamp with its timezone', () => {
  const result = inspect(`<script type="application/ld+json">
    {"@graph":[{"@type":"NewsArticle","datePublished":"2024-05-01T10:00:00+03:00","dateModified":"2024-07-01"}]}
    </script><meta property="article:published_time" content="2024-06-01T00:00:00Z">${article}`);
  assert.deepEqual(result.publication, {
    date: new Date('2024-05-01T07:00:00Z'),
    dayOnly: false,
  });
});

test('publisher date falls back to explicit publication metadata only', () => {
  const invalid =
    '<script type="application/ld+json">{"@type":"Article","datePublished":"2024-02-31"}</script>';
  assert.equal(
    inspect(
      invalid +
        '<meta property="article:modified_time" content="2024-01-01"><time datetime="2024-01-01"></time>' +
        article,
    ).publication,
    undefined,
  );
  assert.deepEqual(
    inspect(
      invalid +
        '<meta property="article:published_time" content="2024-01-01">' +
        article,
    ).publication,
    { date: new Date('2024-01-01'), dayOnly: true },
  );
  assert.equal(
    inspect(
      '<meta property="article:published_time" content="2999-01-01">' + article,
    ).publication,
    undefined,
  );
  assert.equal(
    inspect(
      '<time itemprop="datePublished" datetime="2024-04-04T10:00:00Z"></time>' +
        article,
    ).publication.date.toISOString(),
    '2024-04-04T10:00:00.000Z',
  );
});
