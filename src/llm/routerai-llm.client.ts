import { ConfigService } from '@nestjs/config';
import { OpenAiCompatibleLlmClient } from './openai-compatible-llm.client';
import type { LlmChatRequest } from './llm.types';
import {
  DEFAULT_ROUTERAI_MODEL,
  readRouterAiConfig,
  ROUTERAI_CHAT_URL,
} from './routerai.config';

export class RouterAiLlmClient extends OpenAiCompatibleLlmClient {
  private readonly providers: string[];

  constructor(config: ConfigService) {
    const settings = readRouterAiConfig(
      {
        ROUTERAI_API_KEY: config.get('ROUTERAI_API_KEY'),
        ROUTERAI_MODEL: config.get('ROUTERAI_MODEL'),
        ROUTERAI_DEEPSEEK_PROVIDERS: config.get('ROUTERAI_DEEPSEEK_PROVIDERS'),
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
    this.providers = settings.providers;
  }

  protected override requestBody(request: LlmChatRequest) {
    const body = super.requestBody(request);
    if (body.model === DEFAULT_ROUTERAI_MODEL && this.providers.length > 0) {
      body.provider = {
        order: this.providers,
        allow_fallbacks: false,
      };
    }
    return body;
  }
}
