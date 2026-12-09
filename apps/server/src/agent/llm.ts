export type LlmRequest = { instructions: string; input: unknown; json?: boolean };

export interface LlmClient {
  complete(request: LlmRequest): Promise<string>;
}
