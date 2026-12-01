import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { AuthenticatedUser } from './authenticated-user';

// Адаптер должен проверять токен/сессию либо использовать проверенный auth-контекст.
// Декодирование JWT без проверки подписи не является аутентификацией.
export abstract class Authenticator {
  abstract authenticate(context: ExecutionContext): Promise<AuthenticatedUser>;
}

@Injectable()
export class UnconfiguredAuthenticator extends Authenticator {
  async authenticate(): Promise<AuthenticatedUser> {
    throw new UnauthorizedException('Authentication is not configured');
  }
}

export function validateIdentity(value: AuthenticatedUser): AuthenticatedUser {
  if (
    !value ||
    typeof value.iss !== 'string' ||
    !value.iss.trim() ||
    typeof value.sub !== 'string' ||
    !value.sub.trim() ||
    (value.email !== undefined &&
      (typeof value.email !== 'string' || !value.email.trim()))
  ) {
    throw new UnauthorizedException('Invalid authenticated identity');
  }

  // Копируем только разрешённые поля, не принимая внутренний ID из контекста.
  return { iss: value.iss, sub: value.sub, email: value.email };
}

// HTTP-клиент не может заполнить этот контекст через тело или заголовки запроса.
const identities = new WeakMap<object, AuthenticatedUser>();

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly authenticator: Authenticator) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<object>();
    identities.delete(request);
    const identity = validateIdentity(
      await this.authenticator.authenticate(context),
    );
    identities.set(request, identity);
    return true;
  }
}

export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthenticatedUser => {
    const identity = identities.get(
      context.switchToHttp().getRequest<object>(),
    );
    if (!identity) throw new UnauthorizedException();
    return identity;
  },
);
