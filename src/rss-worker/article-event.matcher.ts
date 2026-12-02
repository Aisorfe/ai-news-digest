import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LlmClient } from '../llm/llm-client';
import { LlmClientError } from '../llm/llm.errors';
import { RouterAiLlmClient } from '../llm/routerai-llm.client';
import type { SimilarEventMatch } from './event-similarity.repository';
import { ARTICLE_EVENT_MATCHER_SYSTEM_PROMPT } from './article-event-matcher.prompt';

export type EventMatchCandidate = Pick<
  SimilarEventMatch,
  'id' | 'summaryStandard'
>;

@Injectable()
export class ArticleEventMatcher {
  private readonly client: LlmClient;

  constructor(config: ConfigService, @Optional() client?: LlmClient) {
    this.client = client ?? new RouterAiLlmClient(config);
  }

  async match(
    articleSummary: string,
    candidates: readonly EventMatchCandidate[],
  ): Promise<string | null> {
    if (!candidates.length) return null;
    const completion = await this.client.complete({
      temperature: 0,
      messages: [
        { role: 'system', content: ARTICLE_EVENT_MATCHER_SYSTEM_PROMPT },
        {
          role: 'user',
          content: JSON.stringify({
            article: { summary_standard: articleSummary },
            events: candidates.map((event) => ({
              id: event.id,
              standard_summary: event.summaryStandard,
            })),
          }),
        },
      ],
    });
    const result = completion.content.trim();
    if (result === 'null') return null;
    if (candidates.some(({ id }) => id === result)) return result;
    throw new LlmClientError(
      'invalid_response',
      'LLM returned an event id outside the candidate set',
    );
  }
}
