import {
  BadGatewayException,
  GatewayTimeoutException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { DatabaseService } from '../database/database.service';
import { trackLlmCall } from '../llm/llm-usage';
import { LlmClient } from '../llm/llm-client';
import { LlmClientError } from '../llm/llm.errors';
import { RouterAiLlmClient } from '../llm/routerai-llm.client';
import { TopicQueryGenerator } from './topic-query.generator';
import { readRouterAiConfig } from './routerai.config';
import { TOPIC_QUERY_SYSTEM_PROMPT } from './topic-query.prompt';

export class RouterAiTopicQueryGenerator extends TopicQueryGenerator {
  private readonly logger = new Logger(RouterAiTopicQueryGenerator.name);
  private readonly settings;
  private readonly client: LlmClient;

  constructor(
    config: ConfigService,
    client?: LlmClient,
    private readonly database?: DatabaseService,
  ) {
    super();
    this.settings = readRouterAiConfig(
      {
        ROUTERAI_API_KEY: config.get('ROUTERAI_API_KEY'),
        ROUTERAI_MODEL: config.get('ROUTERAI_MODEL'),
        ROUTERAI_TIMEOUT_MS: config.get('ROUTERAI_TIMEOUT_MS'),
      },
      true,
    );
    this.client = client ?? new RouterAiLlmClient(config);
  }

  async generate(text: string, signal?: AbortSignal): Promise<unknown> {
    try {
      return await trackLlmCall(
        this.logger,
        this.database?.db,
        'topic_generation',
        (onCompletion) =>
          this.client.completeJson(
            {
              signal,
              model: this.settings.model,
              temperature: 0.2,
              maxTokens: 4096,
              reasoningEffort: 'high',
              messages: [
                { role: 'system', content: TOPIC_QUERY_SYSTEM_PROMPT },
                { role: 'user', content: JSON.stringify({ topic: text }) },
              ],
            },
            onCompletion,
          ),
      );
    } catch (error) {
      if (error instanceof LlmClientError && error.code === 'timeout') {
        throw new GatewayTimeoutException('RouterAI request timed out');
      }
      if (error instanceof LlmClientError && error.code === 'http')
        throw new BadGatewayException(
          `RouterAI request failed (HTTP ${error.status})`,
        );
      if (error instanceof LlmClientError && error.code === 'invalid_response')
        throw new BadGatewayException('RouterAI returned an invalid response');
      if (error instanceof LlmClientError && error.code === 'incomplete')
        throw new BadGatewayException(
          'RouterAI did not complete topic generation',
        );
      if (
        error instanceof LlmClientError &&
        ['refusal', 'empty_response'].includes(error.code)
      )
        throw new BadGatewayException('RouterAI returned no topic plan');
      throw new BadGatewayException('RouterAI topic generation failed');
    }
  }
}
