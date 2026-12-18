import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseService } from '../../database/database.service';
import type { EventNewsType } from '../../database/schema';
import { LlmClient } from '../../llm/llm-client';
import { LlmClientError } from '../../llm/llm.errors';
import { RouterAiLlmClient } from '../../llm/routerai-llm.client';
import { articleEventSettings } from './article-event.config';
import { trackLlmCall } from '../../llm/llm-usage';
import { ARTICLE_SUMMARY_SYSTEM_PROMPT } from './article-event.prompt';
import { rssWorkerSettings } from '../rss-worker.config';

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
  private readonly freshnessWindowHours: number;

  constructor(
    config: ConfigService,
    @Optional() client?: LlmClient,
    @Optional() private readonly database?: DatabaseService,
  ) {
    this.settings = articleEventSettings(config);
    this.freshnessWindowHours =
      rssWorkerSettings(config).RSS_ARTICLE_MAX_AGE_HOURS;
    this.client = client ?? new RouterAiLlmClient(config);
  }

  async summarize(input: ArticleEventInput): Promise<{
    short: string;
    standard: string;
    occurredAt: Date | null;
    newsType: EventNewsType | 'retrospective';
  }> {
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
                  freshnessWindowHours: this.freshnessWindowHours,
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
      !result.standard.trim() ||
      !('newsType' in result) ||
      (result.newsType !== 'current_event' &&
        result.newsType !== 'new_information' &&
        result.newsType !== 'retrospective') ||
      !('occurredOn' in result)
    ) {
      throw new LlmClientError(
        'invalid_response',
        'Article summarizer must return summaries, a news type and an occurrence date or null',
      );
    }
    let occurredAt: Date | null = null;
    if (result.occurredOn !== null) {
      if (
        typeof result.occurredOn !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(result.occurredOn)
      ) {
        throw new LlmClientError('invalid_response', 'Invalid occurrence date');
      }
      occurredAt = new Date(`${result.occurredOn}T00:00:00.000Z`);
      if (
        !Number.isFinite(occurredAt.getTime()) ||
        occurredAt.toISOString().slice(0, 10) !== result.occurredOn
      ) {
        throw new LlmClientError('invalid_response', 'Invalid occurrence date');
      }
    }
    // Calendar dates have day precision; preserve events that could overlap
    // the freshness window even when their exact occurrence time is unknown.
    const stale =
      result.newsType === 'current_event' &&
      occurredAt !== null &&
      input.publishedAt != null &&
      occurredAt.getTime() + 24 * 60 * 60 * 1000 <=
        input.publishedAt.getTime() -
          this.freshnessWindowHours * 60 * 60 * 1000;
    return {
      short: result.short.trim(),
      standard: result.standard.trim(),
      occurredAt,
      newsType: stale ? 'retrospective' : result.newsType,
    };
  }
}
