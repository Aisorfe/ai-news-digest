import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LlmClient } from '../llm/llm-client';
import { RouterAiLlmClient } from '../llm/routerai-llm.client';
import { articleEventSettings } from './article-event.config';
import { ARTICLE_EVENT_SYSTEM_PROMPT } from './article-event.prompt';

export interface EventCandidate {
  eventText: string;
  evidence: string[];
}

export interface ArticleEventInput {
  title: string;
  publishedAt: Date | null;
  body: string;
}

@Injectable()
export class ArticleEventExtractor {
  private readonly settings;
  private readonly client: LlmClient;

  constructor(config: ConfigService, @Optional() client?: LlmClient) {
    this.settings = articleEventSettings(config);
    this.client = client ?? new RouterAiLlmClient(config);
  }

  async extract(input: ArticleEventInput): Promise<EventCandidate[]> {
    const raw = await this.client.completeJson({
      reasoningEffort: 'none',
      messages: [
        { role: 'system', content: ARTICLE_EVENT_SYSTEM_PROMPT },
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
    return parseEventCandidates(raw);
  }
}

export function parseEventCandidates(value: unknown): EventCandidate[] {
  if (!object(value) || !Array.isArray(value.eventCandidates))
    throw new Error('LLM event candidates have an invalid shape');
  return value.eventCandidates.map((candidate) => {
    if (
      !object(candidate) ||
      Object.keys(candidate).some(
        (key) => !['eventText', 'evidence'].includes(key),
      ) ||
      typeof candidate.eventText !== 'string' ||
      !candidate.eventText.trim() ||
      !Array.isArray(candidate.evidence) ||
      candidate.evidence.length < 1 ||
      candidate.evidence.length > 2 ||
      candidate.evidence.some(
        (evidence) => typeof evidence !== 'string' || !evidence.trim(),
      )
    )
      throw new Error('LLM event candidate has an invalid shape');
    return {
      eventText: candidate.eventText.trim(),
      evidence: candidate.evidence.map((evidence) => evidence.trim()),
    };
  });
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
