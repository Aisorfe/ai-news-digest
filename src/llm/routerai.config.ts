export const DEFAULT_ROUTERAI_MODEL = 'deepseek/deepseek-v4.1-flash-1017';
export const ROUTERAI_CHAT_URL = 'https://routerai.ru/api/v1/chat/completions';
export const ROUTERAI_EMBEDDINGS_URL = 'https://routerai.ru/api/v1/embeddings';
export const DEFAULT_ROUTERAI_EMBEDDING_MODEL = 'qwen/qwen3-embedding-8b';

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
    throw new Error('ROUTERAI_API_KEY must be configured for RouterAI');
  }
  const model = config.ROUTERAI_MODEL ?? DEFAULT_ROUTERAI_MODEL;
  if (typeof model !== 'string' || !model.trim()) {
    throw new Error('ROUTERAI_MODEL must be a non-empty string');
  }
  const providerList = config.ROUTERAI_DEEPSEEK_PROVIDERS ?? '';
  if (typeof providerList !== 'string') {
    throw new Error(
      'ROUTERAI_DEEPSEEK_PROVIDERS must be a comma-separated list',
    );
  }
  const providers = providerList.trim()
    ? providerList.split(',').map((provider) => provider.trim())
    : [];
  if (providers.some((provider) => !/^[a-z0-9][a-z0-9-]*$/.test(provider))) {
    throw new Error(
      'ROUTERAI_DEEPSEEK_PROVIDERS must contain valid provider IDs',
    );
  }
  const timeoutMs = Number(config.ROUTERAI_TIMEOUT_MS ?? 60000);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300000) {
    throw new Error(
      'ROUTERAI_TIMEOUT_MS must be an integer between 1 and 300000',
    );
  }
  return { apiKey: apiKey.trim(), model: model.trim(), timeoutMs, providers };
}

export function readRouterAiEmbeddingConfig(config: Record<string, unknown>) {
  const common = readRouterAiConfig(config, true);
  const model =
    config.ROUTERAI_EMBEDDING_MODEL ?? DEFAULT_ROUTERAI_EMBEDDING_MODEL;
  if (typeof model !== 'string' || !model.trim())
    throw new Error('ROUTERAI_EMBEDDING_MODEL must be a non-empty string');
  return { ...common, embeddingModel: model.trim() };
}
