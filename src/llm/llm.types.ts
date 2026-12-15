export type LlmMessageRole = 'system' | 'developer' | 'user' | 'assistant';

export interface LlmMessage {
  role: LlmMessageRole;
  content: string;
}

export interface LlmChatRequest {
  messages: readonly LlmMessage[];
  model?: string;
  temperature?: number;
  maxTokens?: number;
  responseFormat?: 'text' | 'json_object';
  reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high';
  signal?: AbortSignal;
}

export interface LlmCompletion {
  content: string;
  finishReason: string;
  model?: string;
  usage?: Record<string, unknown>;
}

export interface OpenAiCompatibleClientOptions {
  endpoint: string;
  apiKey: string;
  defaultModel: string;
  timeoutMs: number;
  providerName?: string;
  fetchImpl?: typeof fetch;
}

export type LlmResponseMetadata = Pick<LlmCompletion, 'model' | 'usage'>;
