import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseService } from '../../database/database.service';
import { LlmClient } from '../../llm/llm-client';
import { LlmClientError } from '../../llm/llm.errors';
import { RouterAiLlmClient } from '../../llm/routerai-llm.client';
import { articleEventSettings } from './article-event.config';
import { trackLlmCall } from '../../llm/llm-usage';
import { ARTICLE_SUMMARY_SYSTEM_PROMPT } from './article-event.prompt';

export interface ArticleEventInput {
  title: string;
  publishedAt: Date | null;
  body: string;
}

@Injectable()
export class ArticleEventSummarizer {
  private readonly logger = new Logger(ArticleEventSummarizer.name);
  private readonly settings;
  private readonly client: LlmClient;

  constructor(
    config: ConfigService,
    @Optional() client?: LlmClient,
    @Optional() private readonly database?: DatabaseService,
  ) {
    this.settings = articleEventSettings(config);
    this.client = client ?? new RouterAiLlmClient(config);
  }

  async summarize(
    input: ArticleEventInput,
  ): Promise<{ short: string; standard: string }> {
    const result = await trackLlmCall(
      this.logger,
      this.database?.db,
      'summarization',
      (onCompletion) =>
        this.client.completeJson(
          {
            reasoningEffort: 'none',
            messages: [
              { role: 'system', content: ARTICLE_SUMMARY_SYSTEM_PROMPT },
              {
                role: 'user',
                content: JSON.stringify({
                  title: input.title,
                  publicationTimestamp:
                    input.publishedAt?.toISOString() ?? null,
                  articleBody: input.body.slice(
                    0,
                    this.settings.ARTICLE_LLM_MAX_CHARS,
                  ),
                }),
              },
            ],
          },
          onCompletion,
        ),
    );
    if (
      result === null ||
      typeof result !== 'object' ||
      !('short' in result) ||
      typeof result.short !== 'string' ||
      !result.short.trim() ||
      !('standard' in result) ||
      typeof result.standard !== 'string' ||
      !result.standard.trim()
    ) {
      throw new LlmClientError(
        'invalid_response',
        'Article summarizer must return non-empty short and standard summaries',
      );
    }
    return { short: result.short.trim(), standard: result.standard.trim() };
  }
}
