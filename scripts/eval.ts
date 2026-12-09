import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { requirementsSchema } from '@ipove/shared';
import dotenv from 'dotenv';
import { z } from 'zod';
import { OpenAiLlmClient } from '../apps/server/src/agent/openai.js';
import { parseRequirements } from '../apps/server/src/agent/requirements.js';

const casesSchema = z.array(z.object({
  message: z.string(),
  previous: requirementsSchema.optional(),
  expected: requirementsSchema,
}));

async function evaluate(): Promise<number> {
  dotenv.config({ path: fileURLToPath(new URL('../.env', import.meta.url)), quiet: true });
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  const model = process.env.LLM_MODEL?.trim();
  if (!apiKey || !model) {
    console.error('შეავსე OPENAI_API_KEY და LLM_MODEL .env ფაილში.');
    return 1;
  }
  const fixtures = casesSchema.parse(JSON.parse(readFileSync(new URL('../data/requests.ka.json', import.meta.url), 'utf8')));
  const client = new OpenAiLlmClient(apiKey, model);
  const now = new Date('2026-12-08T21:00:00Z');
  let mismatches = 0;
  for (const [index, fixture] of fixtures.entries()) {
    try {
      const actual = await parseRequirements(client, fixture.message, fixture.previous ?? null, now);
      if (isDeepStrictEqual(actual, fixture.expected)) continue;
      console.log(`შემთხვევა ${index + 1}: ${fixture.message}`);
      for (const key of Object.keys(fixture.expected) as (keyof typeof actual)[]) {
        if (!isDeepStrictEqual(actual[key], fixture.expected[key])) {
          console.log(JSON.stringify({ field: key, expected: fixture.expected[key], actual: actual[key] }));
        }
      }
    } catch {
      console.log(`შემთხვევა ${index + 1}: მოთხოვნა ვერ დამუშავდა.`);
    }
    mismatches += 1;
  }
  console.log(`შეუსაბამობა: ${mismatches}/${fixtures.length}`);
  return Number(mismatches > 0);
}

evaluate().then(code => { process.exitCode = code; }).catch(() => {
  console.error('შეფასების ფაილი ვერ დამუშავდა.');
  process.exitCode = 1;
});
