import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LlmClient } from '../llm/llm-client';
import { LlmClientError } from '../llm/llm.errors';
import { RouterAiLlmClient } from '../llm/routerai-llm.client';
import { TOPIC_EVENT_MATCHER_SYSTEM_PROMPT } from '../topics/topic-event-matcher.prompt';

@Injectable()
export class TopicEventMatcher {
  private readonly client: LlmClient;

  constructor(config: ConfigService, @Optional() client?: LlmClient) {
    this.client = client ?? new RouterAiLlmClient(config);
  }

  async match(
    summary: string,
    matchCriteria: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<{ isMatch: boolean; usage?: Record<string, unknown> }> {
    const completion = await this.client.complete({
      signal,
      temperature: 0,
      responseFormat: 'json_object',
      messages: [
        { role: 'system', content: TOPIC_EVENT_MATCHER_SYSTEM_PROMPT },
        {
          role: 'user',
          content: JSON.stringify({ event: { summary }, matchCriteria }),
        },
      ],
    });

    let result: unknown;
    try {
      result = JSON.parse(completion.content);
    } catch {
      throw new LlmClientError(
        'invalid_json',
        'Topic matcher returned invalid JSON',
      );
    }
    if (
      !result ||
      typeof result !== 'object' ||
      !('isMatch' in result) ||
      typeof result.isMatch !== 'boolean'
    ) {
      throw new LlmClientError(
        'invalid_response',
        'Topic matcher must return a boolean isMatch',
      );
    }
    return { isMatch: result.isMatch, usage: completion.usage };
  }
}
