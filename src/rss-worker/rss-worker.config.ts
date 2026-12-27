import { validateDatabaseConfig } from '../config/database';
import { httpUrl } from '../article-resolver/article-resolver.types';
import { readArticleEventConfig } from './article-processing/article-event.config';

export function readRssWorkerConfig(config: Record<string, unknown>) {
  const integer = (name: string, fallback: number, max = 604800000) => {
    const value = Number(config[name] ?? fallback);
    if (!Number.isSafeInteger(value) || value < 1 || value > max) {
      throw new Error(`${name} must be an integer between 1 and ${max}`);
    }
    return value;
  };
  const rankingEnabled = config.RSS_ARTICLE_RANKING_ENABLED ?? false;
  if (
    typeof rankingEnabled !== 'boolean' &&
    rankingEnabled !== 'true' &&
    rankingEnabled !== 'false'
  )
    throw new Error('RSS_ARTICLE_RANKING_ENABLED must be true or false');
  const rankingMode = config.RSS_ARTICLE_RANKING_MODE ?? 'llm';
  if (rankingMode !== 'llm' && rankingMode !== 'local')
    throw new Error('RSS_ARTICLE_RANKING_MODE must be llm or local');
  const source = config.SEARCH_SOURCE ?? 'google_news_rss';
  if (typeof source !== 'string' || !source.trim())
    throw new Error('SEARCH_SOURCE must be a non-empty string');
  const feedUrl =
    config.GOOGLE_NEWS_RSS_URL ?? 'https://news.google.com/rss/search';
  if (typeof feedUrl !== 'string')
    throw new Error('GOOGLE_NEWS_RSS_URL must be an HTTP(S) URL');
  const retryBase = integer('RSS_RETRY_BASE_MS', 60000);
  const consent = config.GOOGLE_NEWS_SOCS ?? '';
  if (typeof consent !== 'string' || !/^[\w.=-]*$/.test(consent))
    throw new Error('GOOGLE_NEWS_SOCS must be a valid SOCS cookie value');
  const retryMax = integer('RSS_RETRY_MAX_MS', 3600000);
  if (retryMax < retryBase)
    throw new Error('RSS_RETRY_MAX_MS must be >= RSS_RETRY_BASE_MS');
  return {
    SEARCH_SOURCE: source.trim(),
    RSS_ARTICLE_RANKING_ENABLED:
      rankingEnabled === true || rankingEnabled === 'true',
    RSS_ARTICLE_RANKING_MODE: rankingMode,
    RSS_ARTICLE_RANKING_INTERVAL_MS: integer(
      'RSS_ARTICLE_RANKING_INTERVAL_MS',
      3600000,
    ),
    GOOGLE_NEWS_RSS_URL: httpUrl(feedUrl),
    GOOGLE_NEWS_SOCS: consent,
    RSS_POLL_INTERVAL_MS: integer('RSS_POLL_INTERVAL_MS', 3600000),
    RSS_WORKER_BATCH_SIZE: integer('RSS_WORKER_BATCH_SIZE', 5, 100),
    RSS_WORKER_CYCLE_MS: integer('RSS_WORKER_CYCLE_MS', 5000, 300000),
    RSS_SOURCE_MIN_INTERVAL_MS: integer(
      'RSS_SOURCE_MIN_INTERVAL_MS',
      1000,
      300000,
    ),
    RSS_RETRY_BASE_MS: retryBase,
    RSS_RETRY_MAX_MS: retryMax,
    RSS_TIMEOUT_MS: integer('RSS_TIMEOUT_MS', 15000, 300000),
    RSS_ARTICLE_MAX_AGE_HOURS: integer('RSS_ARTICLE_MAX_AGE_HOURS', 24, 8760),
    GOOGLE_NEWS_TIMEOUT_MS: integer('GOOGLE_NEWS_TIMEOUT_MS', 15000, 300000),
    ARTICLE_WORKER_CONCURRENCY: integer('ARTICLE_WORKER_CONCURRENCY', 2, 32),
    ARTICLE_WORKER_CYCLE_MS: integer('ARTICLE_WORKER_CYCLE_MS', 5000, 300000),
    ARTICLE_PROCESSING_LEASE_MS: integer(
      'ARTICLE_PROCESSING_LEASE_MS',
      300000,
      604800000,
    ),
    RSS_ARTICLE_CLEANUP_INTERVAL_MS: integer(
      'RSS_ARTICLE_CLEANUP_INTERVAL_MS',
      3600000,
    ),
  };
}

export function validateRssWorkerEnvironment(config: Record<string, unknown>) {
  return {
    ...config,
    ...validateDatabaseConfig(config),
    ...readRssWorkerConfig(config),
    ...readArticleEventConfig(config, true),
  };
}

export function rssWorkerSettings(config: {
  get<T = unknown>(key: string): T | undefined;
}) {
  return readRssWorkerConfig(
    Object.fromEntries(
      [
        'SEARCH_SOURCE',
        'GOOGLE_NEWS_RSS_URL',
        'GOOGLE_NEWS_SOCS',
        'RSS_POLL_INTERVAL_MS',
        'RSS_ARTICLE_RANKING_ENABLED',
        'RSS_ARTICLE_RANKING_MODE',
        'RSS_ARTICLE_RANKING_INTERVAL_MS',
        'RSS_WORKER_BATCH_SIZE',
        'RSS_WORKER_CYCLE_MS',
        'RSS_SOURCE_MIN_INTERVAL_MS',
        'RSS_RETRY_BASE_MS',
        'RSS_RETRY_MAX_MS',
        'RSS_TIMEOUT_MS',
        'RSS_ARTICLE_MAX_AGE_HOURS',
        'GOOGLE_NEWS_TIMEOUT_MS',
        'ARTICLE_WORKER_CONCURRENCY',
        'ARTICLE_WORKER_CYCLE_MS',
        'ARTICLE_PROCESSING_LEASE_MS',
        'RSS_ARTICLE_CLEANUP_INTERVAL_MS',
      ].map((key) => [key, config.get(key)]),
    ),
  );
}
