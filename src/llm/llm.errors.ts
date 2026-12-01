export type LlmErrorCode =
  | 'aborted'
  | 'empty_response'
  | 'http'
  | 'incomplete'
  | 'invalid_json'
  | 'invalid_response'
  | 'network'
  | 'refusal'
  | 'timeout';

export class LlmClientError extends Error {
  constructor(
    readonly code: LlmErrorCode,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'LlmClientError';
  }
}
