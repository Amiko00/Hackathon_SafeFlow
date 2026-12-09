import OpenAI from 'openai';
import type { LlmClient, LlmRequest } from './llm.js';

export class OpenAiLlmClient implements LlmClient {
  private readonly client: OpenAI;

  constructor(apiKey: string, private readonly model: string) {
    this.client = new OpenAI({ apiKey, timeout: 20_000, maxRetries: 0 });
  }

  async complete({ instructions, input, json }: LlmRequest): Promise<string> {
    const response = await this.client.responses.create({
      model: this.model,
      instructions,
      input: JSON.stringify(input),
      store: false,
      ...(json ? { text: { format: { type: 'json_object' as const } } } : {}),
    });
    return response.output_text;
  }
}
