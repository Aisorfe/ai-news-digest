const test = require('node:test');
const assert = require('node:assert/strict');
const {
  assertPublicHttpUrl,
  fetchPublicHttp,
  isPublicIp,
} = require('../dist/article-resolver/public-http');

test('public IP classification rejects local, private and special ranges', () => {
  for (const address of [
    '0.0.0.0',
    '10.0.0.1',
    '100.64.0.1',
    '127.0.0.1',
    '169.254.1.1',
    '172.16.0.1',
    '192.168.1.1',
    '198.51.100.1',
    '203.0.113.1',
    '::',
    '::1',
    '::ffff:127.0.0.1',
    'fc00::1',
    'fe80::1',
    'ff02::1',
    '2001:db8::1',
  ]) {
    assert.equal(isPublicIp(address), false, address);
  }
  assert.equal(isPublicIp('1.1.1.1'), true);
  assert.equal(isPublicIp('2606:4700:4700::1111'), true);
});

test('URL validation checks every DNS result and rejects local hostnames', async () => {
  await assert.rejects(
    assertPublicHttpUrl('http://localhost/article'),
    /public HTTP/,
  );
  await assert.rejects(
    assertPublicHttpUrl('https://publisher.example/article', async () => [
      { address: '1.1.1.1', family: 4 },
      { address: '10.0.0.1', family: 4 },
    ]),
    /public HTTP/,
  );
  assert.equal(
    await assertPublicHttpUrl('https://publisher.example/article', async () => [
      { address: '1.1.1.1', family: 4 },
    ]),
    'https://publisher.example/article',
  );
});

test('manual redirects validate the next target before requesting it', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push([url, init.redirect]);
    return new Response('', {
      status: 302,
      headers: { location: 'http://127.0.0.1/internal' },
    });
  };
  await assert.rejects(
    fetchPublicHttp('https://1.1.1.1/article', {}, { fetchImpl }),
    /public HTTP/,
  );
  assert.deepEqual(calls, [['https://1.1.1.1/article', 'manual']]);
});

test('manual redirects allow a public relative destination and enforce a limit', async () => {
  let calls = 0;
  const success = await fetchPublicHttp(
    'https://1.1.1.1/start',
    {},
    {
      fetchImpl: async (url) => {
        calls++;
        return url.endsWith('/start')
          ? new Response('', {
              status: 301,
              headers: { location: '/article' },
            })
          : new Response('ok');
      },
    },
  );
  assert.equal(calls, 2);
  assert.equal(success.finalUrl, 'https://1.1.1.1/article');
  assert.equal(await success.response.text(), 'ok');

  await assert.rejects(
    fetchPublicHttp(
      'https://1.1.1.1/loop',
      {},
      {
        maxRedirects: 1,
        fetchImpl: async () =>
          new Response('', { status: 302, headers: { location: '/loop' } }),
      },
    ),
    /redirect limit/,
  );
});
