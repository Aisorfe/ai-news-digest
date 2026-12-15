import { ConfigService } from '@nestjs/config';
import { readRouterAiConfig } from '../../llm/routerai.config';

export function readArticleEventConfig(
  config: Record<string, unknown>,
  requireApiKey = true,
) {
  const routerai = readRouterAiConfig(config, requireApiKey);
  const maxChars = Number(config.ARTICLE_LLM_MAX_CHARS ?? 100000);
  if (!Number.isSafeInteger(maxChars) || maxChars < 1000 || maxChars > 1000000)
    throw new Error(
      'ARTICLE_LLM_MAX_CHARS must be an integer between 1000 and 1000000',
    );
  return {
    ROUTERAI_API_KEY: routerai.apiKey,
    ROUTERAI_MODEL: routerai.model,
    ROUTERAI_TIMEOUT_MS: routerai.timeoutMs,
    ARTICLE_LLM_MAX_CHARS: maxChars,
  };
}

export function articleEventSettings(config: ConfigService) {
  return readArticleEventConfig(
    {
      ROUTERAI_API_KEY: config.get('ROUTERAI_API_KEY'),
      ROUTERAI_MODEL: config.get('ROUTERAI_MODEL'),
      ROUTERAI_TIMEOUT_MS: config.get('ROUTERAI_TIMEOUT_MS'),
      ARTICLE_LLM_MAX_CHARS: config.get('ARTICLE_LLM_MAX_CHARS'),
    },
    true,
  );
}
