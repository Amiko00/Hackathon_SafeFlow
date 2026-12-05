import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { parseEnv, tbcOptions } from '../apps/server/src/config.js';
import { TbcAdapter } from '../apps/server/src/payments/TbcAdapter.js';

async function check(): Promise<void> {
  dotenv.config({ path: fileURLToPath(new URL('../.env', import.meta.url)), quiet: true });
  const payId = process.argv[2];
  if (!payId || !/^[A-Za-z0-9_-]{1,128}$/.test(payId)) {
    throw new Error('მიუთითეთ გადახდის იდენტიფიკატორი.');
  }
  const env = parseEnv(process.env);
  if (env.PAYMENT_MODE !== 'tbc') throw new Error('TBC რეჟიმი ჩართული არ არის.');
  const adapter = new TbcAdapter(tbcOptions(env), () => null);
  await adapter.authenticate();
  console.log('TBC ტოკენი დადასტურებულია (OK).');
  const { status } = await adapter.getStatus(payId);
  console.log(JSON.stringify({ status }));
}

check().catch(() => {
  console.error('TBC შემოწმება ვერ დასრულდა. გადაამოწმეთ კონფიგურაცია და გადახდის იდენტიფიკატორი.');
  process.exitCode = 1;
});
