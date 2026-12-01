export function validateDatabaseConfig(config: Record<string, unknown>) {
  if (typeof config.DATABASE_URL !== 'string' || !config.DATABASE_URL) {
    throw new Error('DATABASE_URL is required');
  }
  const url = new URL(config.DATABASE_URL);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
    throw new Error('DATABASE_URL must be a PostgreSQL URL');
  }
  return { DATABASE_URL: config.DATABASE_URL };
}
