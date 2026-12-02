import { validateAuthMode } from '../auth/auth-mode';
import { readAuth0Config } from '../auth/auth0.config';
import { validateTopicsConfig } from '../topics/topics.config';
import { readArticleResolverConfig } from '../article-resolver/article-resolver.config';
import { validateDatabaseConfig } from './database';

export function validateEnvironment(config: Record<string, unknown>) {
  const port = Number(config.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }

  const authMode = validateAuthMode(
    config.AUTH_MODE ?? 'disabled',
    config.NODE_ENV,
  );
  return {
    ...config,
    ...validateDatabaseConfig(config),
    ...validateTopicsConfig(config),
    ...readArticleResolverConfig(config),
    ...(authMode === 'auth0' ? readAuth0Config(config) : {}),
    PORT: port,
    AUTH_MODE: authMode,
  };
}
