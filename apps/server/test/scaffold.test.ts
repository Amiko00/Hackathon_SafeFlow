import request from 'supertest';
import { expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config.js';

it('serves public health in simulation mode with an empty environment', async () => {
  const env = parseEnv({});
  await request(createApp(env.PAYMENT_MODE)).get('/api/health')
    .expect(200, { ok: true, paymentMode: 'sim' });
});

it.each(['TBC_BASE_URL', 'TBC_API_KEY', 'TBC_CLIENT_ID', 'TBC_CLIENT_SECRET'])(
  'requires %s in TBC mode', key => {
    const env = { PAYMENT_MODE: 'tbc', TBC_BASE_URL: 'https://example.test',
      TBC_API_KEY: 'test', TBC_CLIENT_ID: 'test', TBC_CLIENT_SECRET: 'test', [key]: '' };
    expect(() => parseEnv(env)).toThrow(key);
  }
);

it('rejects an unknown payment mode', () => {
  expect(() => parseEnv({ PAYMENT_MODE: 'other' })).toThrow('PAYMENT_MODE');
});
