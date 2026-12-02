require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ConfigService } = require('@nestjs/config');
const { Auth0Authenticator } = require('../dist/auth/auth0.authenticator');
const { readAuth0Config } = require('../dist/auth/auth0.config');

const domain = 'tenant.example.auth0.com';
const issuer = `https://${domain}/`;
const audience = 'https://api.example.com';

test('Auth0 validates the configuration before accepting tokens', () => {
  assert.throws(
    () =>
      readAuth0Config({
        AUTH0_DOMAIN: 'https://' + domain,
        AUTH0_AUDIENCE: audience,
      }),
    /AUTH0_DOMAIN/,
  );
  assert.throws(
    () => readAuth0Config({ AUTH0_DOMAIN: domain }),
    /AUTH0_AUDIENCE/,
  );
});

test('Auth0 checks signature, issuer, audience, expiry and user identity', async (t) => {
  const { SignJWT, exportJWK, generateKeyPair } = await import('jose');
  const { publicKey, privateKey } = await generateKeyPair('RS256', {
    extractable: true,
  });
  const unrelated = await generateKeyPair('RS256');
  const key = {
    ...(await exportJWK(publicKey)),
    kid: 'test-key',
    alg: 'RS256',
  };
  const fetch = t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(String(url), issuer + '.well-known/jwks.json');
    return Response.json({ keys: [key] });
  });
  const authenticator = new Auth0Authenticator(
    new ConfigService({ AUTH0_DOMAIN: domain, AUTH0_AUDIENCE: audience }),
  );
  const mint = (claims = {}, signingKey = privateKey) =>
    new SignJWT({
      iss: issuer,
      aud: audience,
      sub: 'auth0|alice',
      exp: Math.floor(Date.now() / 1000) + 60,
      ...claims,
    })
      .setProtectedHeader({ alg: 'RS256', kid: key.kid })
      .sign(signingKey);
  const authenticate = (token) =>
    authenticator.authenticate({
      switchToHttp: () => ({
        getRequest: () => ({ headers: { authorization: `Bearer ${token}` } }),
      }),
    });
  assert.deepEqual(await authenticate(await mint()), {
    iss: issuer,
    sub: 'auth0|alice',
  });
  const verifiedEmailClaim =
    'https://api.ai-news-digest.example/verified_email';
  assert.deepEqual(
    await authenticate(
      await mint({ [verifiedEmailClaim]: 'alice@example.com' }),
    ),
    { iss: issuer, sub: 'auth0|alice', email: 'alice@example.com' },
  );
  assert.deepEqual(
    await authenticate(
      await mint({ email: 'ignored@example.com', [verifiedEmailClaim]: ' ' }),
    ),
    { iss: issuer, sub: 'auth0|alice' },
  );
  for (const token of [
    'local-alice',
    await mint({}, unrelated.privateKey),
    await mint({ iss: 'https://wrong.example.com/' }),
    await mint({ aud: 'spa-client-id' }),
    await mint({ exp: 1 }),
    await mint({ exp: undefined }),
    await mint({ sub: 'service@clients', gty: 'client-credentials' }),
  ]) {
    await assert.rejects(authenticate(token), {
      name: 'UnauthorizedException',
    });
  }
  assert.equal(fetch.mock.callCount(), 1);
});
