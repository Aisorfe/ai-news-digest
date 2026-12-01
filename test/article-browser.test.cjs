const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createBrowserChecker,
} = require('../dist/article-resolver/browser-checker');

const url = 'https://example.com/article';
const paragraph =
  'Researchers published detailed findings from a new technology study. The report describes experiments, practical results, and the implications for future products and the wider industry. ';
const articleHtml = `<title>Research findings</title><article>${`<p>${paragraph}</p>`.repeat(12)}</article>`;

function fixture({
  html = articleHtml,
  status = 200,
  idleError,
  navigationError,
} = {}) {
  const stats = {
    launches: 0,
    contexts: 0,
    contextsClosed: 0,
    browsersClosed: 0,
  };
  const frame = {};
  return {
    stats,
    launch: async () => {
      stats.launches++;
      return {
        createBrowserContext: async () => {
          stats.contexts++;
          return {
            newPage: async () => ({
              setViewport: async () => {},
              setExtraHTTPHeaders: async () => {},
              setDefaultTimeout() {},
              on() {},
              mainFrame: () => frame,
              goto: async () => {
                if (navigationError) throw navigationError;
                return { status: () => status };
              },
              waitForNetworkIdle: async () => {
                if (idleError) throw idleError;
              },
              url: () => url,
              evaluate: async () => 'text/html',
              content: async () => (typeof html === 'function' ? html() : html),
            }),
            close: async () => {
              stats.contextsClosed++;
            },
          };
        },
        close: async () => {
          stats.browsersClosed++;
        },
      };
    },
  };
}

test('browser starts lazily, reuses the process, and closes each context', async () => {
  const f = fixture();
  const checker = createBrowserChecker({ launch: f.launch });
  assert.equal(f.stats.launches, 0);
  try {
    const result = await checker.check(url);
    assert.equal(result.articleTextPresent, true);
    assert.ok(result.text.includes('Researchers published'));
    await checker.check(url);
    assert.equal(f.stats.launches, 1);
    assert.equal(f.stats.contexts, 2);
    assert.equal(f.stats.contextsClosed, 2);
  } finally {
    await checker.close();
  }
  assert.equal(f.stats.browsersClosed, 1);
});

test('persistent advertising requests do not discard available article text', async () => {
  const timeout = Object.assign(new Error('Network idle timeout'), {
    name: 'TimeoutError',
  });
  const f = fixture({ idleError: timeout });
  const checker = createBrowserChecker({ launch: f.launch });
  try {
    const result = await checker.check(url);
    assert.equal(result.articleTextPresent, true);
    assert.ok(
      result.evidence.some((item) => item.includes('may be incomplete')),
    );
  } finally {
    await checker.close();
  }
});

test('navigation failure is recorded and its browser context is closed', async () => {
  const f = fixture({
    navigationError: new Error('net::ERR_NAME_NOT_RESOLVED'),
  });
  const checker = createBrowserChecker({ launch: f.launch });
  try {
    const result = await checker.check(url);
    assert.equal(result.classification, 'browser_failed');
    assert.equal(result.articleTextPresent, null);
    assert.equal(f.stats.contextsClosed, 1);
  } finally {
    await checker.close();
  }
});

test('a browser receiving a challenge does not count as successful extraction', async () => {
  const f = fixture({ html: '<title>Just a moment...</title>', status: 403 });
  const checker = createBrowserChecker({ launch: f.launch });
  try {
    const result = await checker.check(url);
    assert.equal(result.classification, 'blocked');
    assert.equal(result.articleTextPresent, false);
  } finally {
    await checker.close();
  }
});

test('waits for delayed article rendering even after network idle', async () => {
  let reads = 0;
  const f = fixture({
    html: () =>
      ++reads === 1
        ? '<div id="root"></div><script src="app.js"></script>'
        : articleHtml,
  });
  const checker = createBrowserChecker({
    launch: f.launch,
    renderTimeoutMs: 100,
  });
  try {
    const result = await checker.check(url);
    assert.equal(result.articleTextPresent, true);
    assert.equal(reads, 2);
  } finally {
    await checker.close();
  }
});

test('missing browser binary is reported and does not repeatedly launch per URL', async () => {
  let launches = 0;
  const checker = createBrowserChecker({
    launch: async () => {
      launches++;
      throw new Error('Chrome not installed');
    },
  });
  try {
    assert.equal((await checker.check(url)).classification, 'browser_failed');
    assert.equal((await checker.check(url)).classification, 'browser_failed');
    assert.equal(launches, 1);
  } finally {
    await checker.close();
  }
});
