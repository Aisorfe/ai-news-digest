const test = require('node:test');
const assert = require('node:assert/strict');
const {
  checkWithFallback,
} = require('../dist/article-resolver/check-with-fallback');

const url = 'https://example.com/article';
const found = {
  classification: 'article_text_found',
  articleTextPresent: true,
  text: 'Article text',
  wordCount: 300,
};
const blocked = {
  classification: 'blocked',
  articleTextPresent: false,
  status: 401,
  evidence: ['HTTP 401'],
};

test('HTTP success avoids the browser entirely and retains extracted text', async () => {
  const result = await checkWithFallback(url, {
    httpCheck: async () => found,
    browserCheck: async () => {
      throw new Error('Browser should not be called');
    },
  });
  assert.equal(result.retrievalMethod, 'http');
  assert.equal(result.text, 'Article text');
  assert.deepEqual(result.attempts, { http: found });
});

test('browser success after HTTP 401 preserves both outcomes and the threshold', async () => {
  const result = await checkWithFallback(url, {
    minWords: 150,
    httpCheck: async () => blocked,
    browserCheck: async (input, options) => {
      assert.equal(input, url);
      assert.equal(options.minWords, 150);
      return found;
    },
  });
  assert.equal(result.retrievalMethod, 'puppeteer');
  assert.equal(result.articleTextPresent, true);
  assert.equal(result.attempts.http.status, 401);
  assert.equal(result.attempts.puppeteer.text, 'Article text');
});

test('a network error also triggers the browser', async () => {
  const result = await checkWithFallback(url, {
    httpCheck: async () => ({
      classification: 'request_failed',
      articleTextPresent: null,
    }),
    browserCheck: async () => found,
  });
  assert.equal(result.retrievalMethod, 'puppeteer');
});

test('browser failure preserves the HTTP diagnosis and exposes the browser error', async () => {
  const failed = {
    classification: 'browser_failed',
    articleTextPresent: null,
    evidence: ['Chrome not installed'],
  };
  const result = await checkWithFallback(url, {
    httpCheck: async () => blocked,
    browserCheck: async () => failed,
  });
  assert.equal(result.classification, 'blocked');
  assert.equal(result.retrievalMethod, null);
  assert.deepEqual(result.attempts.puppeteer, failed);
});

test('browser paywall remains a negative result', async () => {
  const result = await checkWithFallback(url, {
    httpCheck: async () => blocked,
    browserCheck: async () => ({
      classification: 'paywall_suspected',
      articleTextPresent: false,
    }),
  });
  assert.equal(result.classification, 'paywall_suspected');
  assert.equal(result.retrievalMethod, null);
});

test('HTTP-only mode preserves missing text without browser attempts', async () => {
  const result = await checkWithFallback(url, {
    httpCheck: async () => blocked,
  });
  assert.equal(result.articleTextPresent, false);
  assert.deepEqual(result.attempts, { http: blocked });
});
