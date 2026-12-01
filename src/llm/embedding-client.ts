export interface EmbeddingRequest {
  input: string;
  model?: string;
  dimensions: number;
  signal?: AbortSignal;
}

export abstract class EmbeddingClient {
  abstract embed(request: EmbeddingRequest): Promise<number[]>;
}
