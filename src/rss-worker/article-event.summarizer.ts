import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LlmClient } from '../llm/llm-client';
import { RouterAiLlmClient } from '../llm/routerai-llm.client';
import { articleEventSettings } from './article-event.config';
import { ARTICLE_SUMMARY_SYSTEM_PROMPT } from './article-event.prompt';

export interface ArticleEventInput {
  title: string;
  publishedAt: Date | null;
  body: string;
}

@Injectable()
export class ArticleEventSummarizer {
  private readonly settings;
  private readonly client: LlmClient;

  constructor(config: ConfigService, @Optional() client?: LlmClient) {
    this.settings = articleEventSettings(config);
    this.client = client ?? new RouterAiLlmClient(config);
  }

  async summarize(input: ArticleEventInput): Promise<string> {
    const completion = await this.client.complete({
      reasoningEffort: 'none',
      messages: [
        { role: 'system', content: ARTICLE_SUMMARY_SYSTEM_PROMPT },
        {
          role: 'user',
          content: JSON.stringify({
            title: input.title,
            publicationTimestamp: input.publishedAt?.toISOString() ?? null,
            articleBody: input.body.slice(
              0,
              this.settings.ARTICLE_LLM_MAX_CHARS,
            ),
          }),
        },
      ],
    });
    return completion.content.trim();
  }
}
