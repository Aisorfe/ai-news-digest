import { ConfigService } from '@nestjs/config';
import { OpenAiCompatibleEmbeddingClient } from './openai-compatible-embedding.client';
import {
  readRouterAiEmbeddingConfig,
  ROUTERAI_EMBEDDINGS_URL,
} from './routerai.config';

export class RouterAiEmbeddingClient extends OpenAiCompatibleEmbeddingClient {
  constructor(config: ConfigService) {
    const settings = readRouterAiEmbeddingConfig({
      ROUTERAI_API_KEY: config.get('ROUTERAI_API_KEY'),
      ROUTERAI_TIMEOUT_MS: config.get('ROUTERAI_TIMEOUT_MS'),
      ROUTERAI_EMBEDDING_MODEL: config.get('ROUTERAI_EMBEDDING_MODEL'),
    });
    super({
      endpoint: ROUTERAI_EMBEDDINGS_URL,
      apiKey: settings.apiKey,
      defaultModel: settings.embeddingModel,
      timeoutMs: settings.timeoutMs,
      providerName: 'RouterAI',
    });
  }
}
