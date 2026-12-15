import type { LlmResponseMetadata } from './llm.types';

export interface EmbeddingRequest {
  input: string;
  model?: string;
  dimensions: number;
  signal?: AbortSignal;
}

export abstract class EmbeddingClient {
  abstract embed(
    request: EmbeddingRequest,
    onCompletion?: (metadata: LlmResponseMetadata) => void,
  ): Promise<number[]>;
}
