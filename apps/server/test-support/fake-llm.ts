import type { LlmClient, LlmRequest } from '../src/agent/llm.js';

export class FakeLlmClient implements LlmClient {
  readonly calls: LlmRequest[] = [];
  constructor(private readonly responses: string[] | ((request: LlmRequest) => string)) {}

  async complete(request: LlmRequest): Promise<string> {
    this.calls.push(request);
    const response = typeof this.responses === 'function' ? this.responses(request) : this.responses.shift();
    if (response === undefined) throw new Error('Unexpected model request');
    return response;
  }
}
