import { EmbeddingClient } from './embedding-client';
import type { EmbeddingRequest } from './embedding-client';
import type { LlmResponseMetadata } from './llm.types';
import { LlmClientError } from './llm.errors';

export interface OpenAiCompatibleEmbeddingOptions {
  endpoint: string;
  apiKey: string;
  defaultModel: string;
  timeoutMs: number;
  providerName?: string;
  fetchImpl?: typeof fetch;
}

export class OpenAiCompatibleEmbeddingClient extends EmbeddingClient {
  private readonly endpoint: string;
  private readonly apiKey: string;
  private readonly defaultModel: string;
  private readonly timeoutMs: number;
  private readonly providerName: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenAiCompatibleEmbeddingOptions) {
    super();
    this.endpoint = endpoint(options.endpoint);
    this.apiKey = required('apiKey', options.apiKey);
    this.defaultModel = required('defaultModel', options.defaultModel);
    if (
      !Number.isSafeInteger(options.timeoutMs) ||
      options.timeoutMs < 1 ||
      options.timeoutMs > 300000
    )
      throw new Error('timeoutMs must be an integer between 1 and 300000');
    this.timeoutMs = options.timeoutMs;
    this.providerName = required(
      'providerName',
      options.providerName ?? 'Embedding provider',
    );
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async embed(
    request: EmbeddingRequest,
    onCompletion?: (metadata: LlmResponseMetadata) => void,
  ): Promise<number[]> {
    const input = required('input', request.input);
    const model = required('model', request.model ?? this.defaultModel);
    if (!Number.isSafeInteger(request.dimensions) || request.dimensions < 1)
      throw new Error('dimensions must be a positive integer');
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
        body: JSON.stringify({
          model,
          input,
          encoding_format: 'float',
          dimensions: request.dimensions,
        }),
        signal,
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new LlmClientError(
          'http',
          `${this.providerName} embedding request failed (HTTP ${response.status})`,
          response.status,
        );
      }
      let envelope: unknown;
      try {
        envelope = await response.json();
      } catch {
        throw new LlmClientError(
          'invalid_response',
          `${this.providerName} returned an invalid embedding response`,
        );
      }
      if (object(envelope)) {
        onCompletion?.({
          model: typeof envelope.model === 'string' ? envelope.model : model,
          usage: object(envelope.usage) ? envelope.usage : undefined,
        });
      }
      return parseEmbedding(envelope, request.dimensions, this.providerName);
    } catch (error) {
      if (error instanceof LlmClientError) throw error;
      if (request.signal?.aborted)
        throw new LlmClientError('aborted', 'Embedding request was aborted');
      if (timeout.aborted)
        throw new LlmClientError(
          'timeout',
          `${this.providerName} embedding request timed out`,
        );
      throw new LlmClientError(
        'network',
        `${this.providerName} embedding request failed`,
      );
    }
  }
}

function parseEmbedding(
  value: unknown,
  dimensions: number,
  providerName: string,
) {
  if (!object(value) || !Array.isArray(value.data) || !object(value.data[0]))
    throw new LlmClientError(
      'invalid_response',
      `${providerName} returned an invalid embedding response`,
    );
  const embedding = value.data[0].embedding;
  if (
    !Array.isArray(embedding) ||
    embedding.length !== dimensions ||
    embedding.some((item) => typeof item !== 'number' || !Number.isFinite(item))
  )
    throw new LlmClientError(
      'invalid_response',
      `${providerName} returned an embedding with invalid dimensions`,
    );
  return embedding as number[];
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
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

function required(name: string, value: string) {
  if (typeof value !== 'string' || !value.trim() || /[\r\n]/.test(value))
    throw new Error(`${name} must be a non-empty single-line string`);
  return value.trim();
}
