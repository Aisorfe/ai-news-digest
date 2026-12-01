import { readRouterAiConfig } from './routerai.config';

export function validateTopicsConfig(config: Record<string, unknown>) {
  const mode = config.TOPIC_GENERATOR_MODE ?? 'disabled';
  if (mode !== 'mock' && mode !== 'disabled' && mode !== 'routerai') {
    throw new Error('TOPIC_GENERATOR_MODE must be disabled, mock or routerai');
  }
  if (
    mode === 'mock' &&
    !['development', 'test'].includes(String(config.NODE_ENV))
  ) {
    throw new Error(
      'TOPIC_GENERATOR_MODE=mock requires NODE_ENV=development or test',
    );
  }
  const routerai = readRouterAiConfig(config, mode === 'routerai');
  const source = config.SEARCH_SOURCE ?? 'google_news_rss';
  if (typeof source !== 'string' || !source.trim()) {
    throw new Error('SEARCH_SOURCE must be a non-empty string');
  }
  let params: unknown = config.SEARCH_SOURCE_PARAMS ?? '{}';
  if (typeof params === 'string') {
    try {
      params = JSON.parse(params);
    } catch {
      throw new Error('SEARCH_SOURCE_PARAMS must be a JSON object');
    }
  }
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    throw new Error('SEARCH_SOURCE_PARAMS must be a JSON object');
  }
  return {
    TOPIC_GENERATOR_MODE: mode,
    SEARCH_SOURCE: source.trim(),
    SEARCH_SOURCE_PARAMS: params as Record<string, unknown>,
    ROUTERAI_MODEL: routerai.model,
    ROUTERAI_TIMEOUT_MS: routerai.timeoutMs,
  };
}
