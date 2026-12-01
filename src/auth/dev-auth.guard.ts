import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Authenticator, AuthGuard } from './auth';
import { validateAuthMode } from './auth-mode';
import type { AuthenticatedUser } from './authenticated-user';

export class LocalAuthenticator extends Authenticator {
  constructor(config: ConfigService) {
    super();
    if (
      validateAuthMode(
        config.get('AUTH_MODE', 'disabled'),
        config.get('NODE_ENV'),
      ) !== 'mock'
    ) {
      throw new Error('LocalAuthenticator requires AUTH_MODE=mock');
    }
  }
  async authenticate(context: ExecutionContext): Promise<AuthenticatedUser> {
    const request = context.switchToHttp().getRequest<{
      headers: { authorization?: string | string[] };
    }>();
    const authorization = request.headers.authorization;
    if (typeof authorization !== 'string') throw new UnauthorizedException();
    const match = /^Bearer (local-alice|local-bob)$/i.exec(authorization);
    // Схема Bearer регистронезависима; сами токены должны совпадать точно.
    const token = match?.[1];
    if (token === 'local-alice') return { iss: 'local-dev', sub: 'alice' };
    if (token === 'local-bob') return { iss: 'local-dev', sub: 'bob' };
    throw new UnauthorizedException();
  }
}

export class DevAuthGuard extends AuthGuard {
  constructor(config: ConfigService) {
    if (
      validateAuthMode(
        config.get('AUTH_MODE', 'disabled'),
        config.get('NODE_ENV'),
      ) !== 'mock'
    ) {
      throw new Error('DevAuthGuard requires AUTH_MODE=mock');
    }
    super(new LocalAuthenticator(config));
  }
}
