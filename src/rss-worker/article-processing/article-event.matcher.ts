import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseService } from '../../database/database.service';
import { trackLlmCall } from '../../llm/llm-usage';
import { LlmClient } from '../../llm/llm-client';
import { LlmClientError } from '../../llm/llm.errors';
import { RouterAiLlmClient } from '../../llm/routerai-llm.client';
import type { SimilarEventMatch } from './event-similarity.repository';
import { readArticleEventMatcherMode } from './article-event.config';
import { matchLocalArticleEvent } from './local-article-event.matcher';
import { ARTICLE_EVENT_MATCHER_SYSTEM_PROMPT } from './article-event-matcher.prompt';

export type EventMatchCandidate = Pick<
  SimilarEventMatch,
  'id' | 'summaryStandard'
> &
  Partial<Pick<SimilarEventMatch, 'similarity' | 'occurredAt'>>;

@Injectable()
export class ArticleEventMatcher {
  private readonly logger = new Logger(ArticleEventMatcher.name);
  private readonly client?: LlmClient;
  readonly mode;

  constructor(
    config: ConfigService,
    @Optional() client?: LlmClient,
    @Optional() private readonly database?: DatabaseService,
  ) {
    this.mode = readArticleEventMatcherMode(
      config.get('ARTICLE_EVENT_MATCHER'),
    );
    if (this.mode === 'llm')
      this.client = client ?? new RouterAiLlmClient(config);
  }

  async match(
    articleSummary: string,
    candidates: readonly EventMatchCandidate[],
    occurredAt?: string | Date | null,
  ): Promise<string | null> {
    if (!candidates.length) return null;
    const client = this.client;
    if (!client)
      return matchLocalArticleEvent(articleSummary, candidates, occurredAt);
    const completion = await trackLlmCall(
      this.logger,
      this.database?.db,
      'article_event_matching',
      async (onCompletion) => {
        const completion = await client.complete({
          temperature: 0,
          reasoningEffort: 'none',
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
        onCompletion(completion);
        return completion;
      },
    );
    const result = completion.content.trim();
    if (result === 'null') return null;
    if (candidates.some(({ id }) => id === result)) return result;
    throw new LlmClientError(
      'invalid_response',
      'LLM returned an event id outside the candidate set',
    );
  }
}
