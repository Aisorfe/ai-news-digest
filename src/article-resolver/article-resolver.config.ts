export function readArticleResolverConfig(config: Record<string, unknown>) {
  const integer = (name: string, fallback: number, min = 1) => {
    const value = Number(config[name] ?? fallback);
    if (!Number.isSafeInteger(value) || value < min || value > 300000) {
      throw new Error(`${name} must be an integer between ${min} and 300000`);
    }
    return value;
  };
  const enabled = config.ARTICLE_BROWSER_ENABLED ?? 'true';
  if (![true, false, 'true', 'false'].includes(enabled as string | boolean)) {
    throw new Error('ARTICLE_BROWSER_ENABLED must be true or false');
  }
  return {
    ARTICLE_BROWSER_ENABLED: enabled === true || enabled === 'true',
    ARTICLE_MIN_WORDS: integer('ARTICLE_MIN_WORDS', 200),
    ARTICLE_HTTP_TIMEOUT_MS: integer('ARTICLE_HTTP_TIMEOUT_MS', 20000),
    ARTICLE_BROWSER_TIMEOUT_MS: integer('ARTICLE_BROWSER_TIMEOUT_MS', 30000),
    ARTICLE_RENDER_TIMEOUT_MS: integer('ARTICLE_RENDER_TIMEOUT_MS', 10000),
    GOOGLE_NEWS_TIMEOUT_MS: integer('GOOGLE_NEWS_TIMEOUT_MS', 15000),
    GOOGLE_NEWS_DELAY_MS: integer('GOOGLE_NEWS_DELAY_MS', 1000, 0),
    RSS_TIMEOUT_MS: integer('RSS_TIMEOUT_MS', 15000),
  };
}
