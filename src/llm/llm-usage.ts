import type { Logger } from '@nestjs/common';
import type { DatabaseService } from '../database/database.service';
import { llmUsage } from '../database/schema';
import { LlmClientError } from './llm.errors';
import type { LlmResponseMetadata } from './llm.types';

export async function trackLlmCall<T>(
  logger: Logger,
  database: Pick<DatabaseService['db'], 'insert'> | undefined,
  stage: typeof llmUsage.$inferInsert.stage,
  call: (onCompletion: (response: LlmResponseMetadata) => void) => Promise<T>,
): Promise<T> {
  const requestedAt = new Date();
  let response: LlmResponseMetadata | undefined;
  try {
    return await call((completion) => {
      response = completion;
    });
  } catch (error) {
    if (!response && error instanceof LlmClientError)
      response = error.completionMetadata;
    throw error;
  } finally {
    const tokens = (name: string) => {
      const value = response?.usage?.[name];
      return typeof value === 'number' &&
        Number.isSafeInteger(value) &&
        value >= 0
        ? value
        : null;
    };
    const usage = {
      requestedAt,
      stage,
      model: response?.model ?? null,
      promptTokens: tokens('prompt_tokens'),
      completionTokens: tokens('completion_tokens'),
      totalTokens: tokens('total_tokens'),
    };
    logger.log({ event: 'article_llm_call', ...usage });
    if (database) {
      try {
        await database.insert(llmUsage).values(usage);
      } catch {
        logger.error({ event: 'article_llm_usage_save_failed', stage });
      }
    }
  }
}
