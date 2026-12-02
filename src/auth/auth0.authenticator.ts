import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Authenticator } from './auth';
import { readAuth0Config } from './auth0.config';
import type { AuthenticatedUser } from './authenticated-user';

const verifiedEmailClaim = 'https://api.ai-news-digest.example/verified_email';

async function createVerifier(issuer: string, audience: string) {
  const { createRemoteJWKSet, jwtVerify } = await import('jose');
  const keys = createRemoteJWKSet(new URL('.well-known/jwks.json', issuer));
  return (token: string) =>
    jwtVerify(token, keys, {
      algorithms: ['RS256'],
      issuer,
      audience,
      requiredClaims: ['iss', 'sub', 'aud', 'exp'],
    });
}

export class Auth0Authenticator extends Authenticator {
  private readonly verifier;

  constructor(config: ConfigService) {
    super();
    const { AUTH0_DOMAIN, AUTH0_AUDIENCE } = readAuth0Config({
      AUTH0_DOMAIN: config.get('AUTH0_DOMAIN'),
      AUTH0_AUDIENCE: config.get('AUTH0_AUDIENCE'),
    });
    this.verifier = createVerifier(`https://${AUTH0_DOMAIN}/`, AUTH0_AUDIENCE);
  }

  async authenticate(context: ExecutionContext): Promise<AuthenticatedUser> {
    const request = context.switchToHttp().getRequest<{
      headers: { authorization?: string | string[] };
    }>();
    const { authorization } = request.headers;
    const token =
      typeof authorization === 'string'
        ? /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/i.exec(authorization)?.[1]
        : undefined;
    if (!token) throw new UnauthorizedException();

    try {
      const verify = await this.verifier;
      const { payload } = await verify(token);
      if (
        !payload.iss ||
        !payload.sub?.trim() ||
        payload.sub.endsWith('@clients') ||
        payload.gty === 'client-credentials'
      ) {
        throw new UnauthorizedException();
      }
      const email = payload[verifiedEmailClaim];
      return {
        iss: payload.iss,
        sub: payload.sub,
        ...(typeof email === 'string' && email.trim()
          ? { email: email.trim() }
          : {}),
      };
    } catch {
      throw new UnauthorizedException();
    }
  }
}
