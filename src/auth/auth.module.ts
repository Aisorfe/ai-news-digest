import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Authenticator, AuthGuard, UnconfiguredAuthenticator } from './auth';
import { validateAuthMode } from './auth-mode';
import { Auth0Authenticator } from './auth0.authenticator';
import { DevAuthGuard, LocalAuthenticator } from './dev-auth.guard';

@Module({
  imports: [ConfigModule],
  providers: [
    {
      provide: Authenticator,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const mode = validateAuthMode(
          config.get('AUTH_MODE', 'disabled'),
          config.get('NODE_ENV'),
        );
        if (mode === 'auth0') return new Auth0Authenticator(config);
        return mode === 'mock'
          ? new LocalAuthenticator(config)
          : new UnconfiguredAuthenticator();
      },
    },
    {
      provide: AuthGuard,
      inject: [ConfigService, Authenticator],
      useFactory: (config: ConfigService, authenticator: Authenticator) => {
        const mode = validateAuthMode(
          config.get('AUTH_MODE', 'disabled'),
          config.get('NODE_ENV'),
        );
        return mode === 'mock'
          ? new DevAuthGuard(config)
          : new AuthGuard(authenticator);
      },
    },
  ],
  exports: [AuthGuard, Authenticator],
})
export class AuthModule {}
