import { ConfigService } from '@nestjs/config';
import { OpenAiCompatibleLlmClient } from './openai-compatible-llm.client';
import { readRouterAiConfig, ROUTERAI_CHAT_URL } from './routerai.config';

export class RouterAiLlmClient extends OpenAiCompatibleLlmClient {
  constructor(config: ConfigService) {
    const settings = readRouterAiConfig(
      {
        ROUTERAI_API_KEY: config.get('ROUTERAI_API_KEY'),
        ROUTERAI_MODEL: config.get('ROUTERAI_MODEL'),
        ROUTERAI_TIMEOUT_MS: config.get('ROUTERAI_TIMEOUT_MS'),
      },
      true,
    );
    super({
      endpoint: ROUTERAI_CHAT_URL,
      apiKey: settings.apiKey,
      defaultModel: settings.model,
      timeoutMs: settings.timeoutMs,
      providerName: 'RouterAI',
    });
  }
}
