import { LlmClient } from './llm-client';
import { LlmClientError } from './llm.errors';
import type {
  LlmChatRequest,
  LlmCompletion,
  LlmMessage,
  OpenAiCompatibleClientOptions,
} from './llm.types';

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export class OpenAiCompatibleLlmClient extends LlmClient {
  private readonly endpoint: string;
  private readonly apiKey: string;
  private readonly defaultModel: string;
  private readonly timeoutMs: number;
  private readonly providerName: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenAiCompatibleClientOptions) {
    super();
    this.endpoint = endpoint(options.endpoint);
    this.apiKey = required('apiKey', options.apiKey, true);
    this.defaultModel = required('defaultModel', options.defaultModel);
    if (
      !Number.isSafeInteger(options.timeoutMs) ||
      options.timeoutMs < 1 ||
      options.timeoutMs > 300000
    ) {
      throw new Error('timeoutMs must be an integer between 1 and 300000');
    }
    this.timeoutMs = options.timeoutMs;
    this.providerName = required(
      'providerName',
      options.providerName ?? 'LLM provider',
    );
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async complete(request: LlmChatRequest): Promise<LlmCompletion> {
    const body = this.requestBody(request);
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const signal = request.signal
      ? AbortSignal.any([request.signal, timeout])
      : timeout;
    try {
      const response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        redirect: 'error',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal,
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new LlmClientError(
          'http',
          `${this.providerName} request failed (HTTP ${response.status})`,
          response.status,
        );
      }
      let envelope: unknown;
      try {
        envelope = await response.json();
      } catch {
        throw new LlmClientError(
          'invalid_response',
          `${this.providerName} returned an invalid response`,
        );
      }
      try {
        return this.parseEnvelope(envelope);
      } catch (error) {
        if (error instanceof LlmClientError && object(envelope)) {
          throw new LlmClientError(error.code, error.message, error.status, {
            model:
              typeof envelope.model === 'string' ? envelope.model : undefined,
            usage: object(envelope.usage) ? envelope.usage : undefined,
          });
        }
        throw error;
      }
    } catch (error) {
      if (error instanceof LlmClientError) throw error;
      if (request.signal?.aborted) {
        throw new LlmClientError('aborted', 'LLM request was aborted');
      }
      if (timeout.aborted) {
        throw new LlmClientError(
          'timeout',
          `${this.providerName} request timed out`,
        );
      }
      throw new LlmClientError(
        'network',
        `${this.providerName} request failed`,
      );
    }
  }

  protected requestBody(request: LlmChatRequest) {
    const model = required('model', request.model ?? this.defaultModel);
    const messages = validateMessages(request.messages);
    const body: Record<string, unknown> = {
      model,
      messages,
      stream: false,
    };
    if (request.temperature !== undefined) {
      if (
        !Number.isFinite(request.temperature) ||
        request.temperature < 0 ||
        request.temperature > 2
      )
        throw new Error('temperature must be between 0 and 2');
      body.temperature = request.temperature;
    }
    if (request.maxTokens !== undefined) {
      if (!Number.isSafeInteger(request.maxTokens) || request.maxTokens < 1)
        throw new Error('maxTokens must be a positive integer');
      body.max_tokens = request.maxTokens;
    }
    if (request.responseFormat === 'json_object')
      body.response_format = { type: 'json_object' };
    if (request.reasoningEffort !== undefined) {
      if (
        !['none', 'minimal', 'low', 'medium', 'high'].includes(
          request.reasoningEffort,
        )
      )
        throw new Error('reasoningEffort is invalid');
      body.reasoning_effort = request.reasoningEffort;
    }
    return body;
  }

  private parseEnvelope(envelope: unknown): LlmCompletion {
    if (!object(envelope) || envelope.error || !Array.isArray(envelope.choices))
      throw new LlmClientError(
        'invalid_response',
        `${this.providerName} returned an invalid response`,
      );
    const choice: unknown = envelope.choices[0];
    if (!object(choice) || !object(choice.message))
      throw new LlmClientError(
        'invalid_response',
        `${this.providerName} returned an invalid response`,
      );
    const finishReason = choice.finish_reason;
    if (finishReason !== undefined && finishReason !== 'stop')
      throw new LlmClientError(
        'incomplete',
        `${this.providerName} did not complete the request`,
      );
    const message = choice.message;
    if (message.refusal)
      throw new LlmClientError(
        'refusal',
        `${this.providerName} refused the request`,
      );
    if (typeof message.content !== 'string' || !message.content.trim())
      throw new LlmClientError(
        'empty_response',
        `${this.providerName} returned no content`,
      );
    return {
      content: message.content,
      finishReason: typeof finishReason === 'string' ? finishReason : 'stop',
      model: typeof envelope.model === 'string' ? envelope.model : undefined,
      usage: object(envelope.usage) ? envelope.usage : undefined,
    };
  }
}

function endpoint(value: string) {
  const url = new URL(value);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new Error('endpoint must be an HTTP(S) URL without credentials');
  return url.href;
}

function required(name: string, value: string, secret = false) {
  if (typeof value !== 'string' || !value.trim() || /[\r\n]/.test(value))
    throw new Error(`${name} must be a non-empty single-line string`);
  if (secret && value.length > 10000) throw new Error(`${name} is too long`);
  return value.trim();
}

function validateMessages(messages: readonly LlmMessage[]) {
  if (!Array.isArray(messages) || !messages.length)
    throw new Error('messages must be a non-empty array');
  return messages.map((message) => {
    if (
      !message ||
      !['system', 'developer', 'user', 'assistant'].includes(message.role) ||
      typeof message.content !== 'string' ||
      !message.content.trim()
    )
      throw new Error('Each LLM message must have a valid role and content');
    return { role: message.role, content: message.content };
  });
}
