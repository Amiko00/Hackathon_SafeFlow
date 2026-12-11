import { z } from 'zod';
import type { TbcOptions } from './payments/TbcAdapter.js';

const optionalText = z.string().trim().optional();
const schema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  DEMO_TOKEN: optionalText,
  DB_PATH: z.string().min(1).default('./data/ipove.db'),
  PAYMENT_MODE: z.enum(['sim', 'tbc']).default('sim'),
  TBC_BASE_URL: z.union([z.url(), z.literal('')]).optional(),
  TBC_API_KEY: optionalText,
  TBC_CLIENT_ID: optionalText,
  TBC_CLIENT_SECRET: optionalText,
  TBC_MAX_CHARGE_TETRI: z.coerce.number().int().positive().default(100),
  PUBLIC_BASE_URL: z.url().optional(),
  OPENAI_API_KEY: optionalText,
  LLM_MODEL: optionalText,
  SCRAPER_DB_PATH: optionalText,
}).superRefine((env, ctx) => {
  if (env.PAYMENT_MODE === 'tbc') {
    for (const key of ['TBC_BASE_URL', 'TBC_API_KEY', 'TBC_CLIENT_ID', 'TBC_CLIENT_SECRET'] as const) {
      if (!env[key]) ctx.addIssue({ code: 'custom', path: [key], message: 'Required for TBC mode' });
    }
  }
});

export function parseEnv(env: NodeJS.ProcessEnv) {
  const result = schema.safeParse(env);
  if (!result.success) {
    throw new Error('Invalid environment settings: ' + result.error.issues.map(issue => issue.path.join('.')).join(', '));
  }
  return result.data;
}

export function tbcOptions(env: ReturnType<typeof parseEnv>): TbcOptions {
  const { TBC_BASE_URL, PUBLIC_BASE_URL, TBC_API_KEY, TBC_CLIENT_ID, TBC_CLIENT_SECRET, TBC_MAX_CHARGE_TETRI } = env;
  if (!TBC_BASE_URL || !PUBLIC_BASE_URL || !TBC_API_KEY || !TBC_CLIENT_ID || !TBC_CLIENT_SECRET) {
    throw new Error('TBC mode requires TBC credentials, TBC_BASE_URL and PUBLIC_BASE_URL');
  }
  return {
    baseUrl: TBC_BASE_URL, publicBaseUrl: PUBLIC_BASE_URL, apiKey: TBC_API_KEY,
    clientId: TBC_CLIENT_ID, clientSecret: TBC_CLIENT_SECRET, maxCharge: TBC_MAX_CHARGE_TETRI,
  };
}
