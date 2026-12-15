import { LlmClientError } from './llm.errors';
import type { LlmChatRequest, LlmCompletion } from './llm.types';

export abstract class LlmClient {
  abstract complete(request: LlmChatRequest): Promise<LlmCompletion>;

  async completeJson<T = unknown>(
    request: LlmChatRequest,
    onCompletion?: (completion: LlmCompletion) => void,
  ): Promise<T> {
    const completion = await this.complete({
      ...request,
      responseFormat: 'json_object',
    });
    onCompletion?.(completion);
    try {
      return JSON.parse(completion.content) as T;
    } catch {
      throw new LlmClientError(
        'invalid_json',
        'LLM returned invalid JSON content',
      );
    }
  }
}
