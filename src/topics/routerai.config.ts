export const DEFAULT_ROUTERAI_MODEL = 'deepseek/deepseek-v4.1-flash-1017';
export const ROUTERAI_CHAT_URL = 'https://routerai.ru/api/v1/chat/completions';

export function readRouterAiConfig(
  config: Record<string, unknown>,
  requireApiKey = false,
) {
  const apiKey = config.ROUTERAI_API_KEY ?? '';
  if (
    typeof apiKey !== 'string' ||
    /[\r\n]/.test(apiKey) ||
    (requireApiKey && !apiKey.trim())
  ) {
    throw new Error(
      'ROUTERAI_API_KEY must be configured for TOPIC_GENERATOR_MODE=routerai',
    );
  }
  const model = config.ROUTERAI_MODEL ?? DEFAULT_ROUTERAI_MODEL;
  if (typeof model !== 'string' || !model.trim()) {
    throw new Error('ROUTERAI_MODEL must be a non-empty string');
  }
  const timeoutMs = Number(config.ROUTERAI_TIMEOUT_MS ?? 60000);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300000) {
    throw new Error(
      'ROUTERAI_TIMEOUT_MS must be an integer between 1 and 300000',
    );
  }
  return { apiKey: apiKey.trim(), model: model.trim(), timeoutMs };
}
