import { createHash, timingSafeEqual } from 'node:crypto';
import express from 'express';
import type { ErrorRequestHandler } from 'express';
import type { Database } from 'better-sqlite3';
import { ZodError } from 'zod';
import { SimulatorAdapter } from './payments/SimulatorAdapter.js';
import type { PaymentAdapter } from './payments/PaymentAdapter.js';
import { ApiError } from './routes/errors.js';
import { purchaseRoutes } from './routes/purchases.js';
import { chatRoute } from './routes/chat.js';
import type { ShoppingAgent } from './agent/agent.js';

type AppOptions = {
  db?: Database; demoToken?: string; simulator?: SimulatorAdapter; tbc?: PaymentAdapter;
  now?: () => Date; agent?: ShoppingAgent;
};
const digest = (value: string) => createHash('sha256').update(value).digest();

export function createApp(paymentMode: 'sim' | 'tbc', options: AppOptions = {}) {
  const app = express();
  app.get('/api/health', (_request, response) => {
    response.json({ ok: true, paymentMode });
  });
  const expected = options.demoToken ? digest(options.demoToken) : null;
  app.use('/api', (req, res, next) => {
    if (req.method === 'POST' && req.path === '/payments/callback') {
      next();
      return;
    }
    const token = req.get('x-demo-token');
    if (!expected || !token || !timingSafeEqual(expected, digest(token))) {
      res.status(401).json({ code: 'UNAUTHORIZED', message: 'დემო ტოკენი არასწორია.' });
      return;
    }
    next();
  });
  app.post('/api/chat', express.json(), chatRoute(options.agent));
  const simulator = paymentMode === 'sim' ? options.simulator ?? new SimulatorAdapter() : undefined;
  const adapter = simulator ?? (paymentMode === 'tbc' ? options.tbc : undefined);
  if (adapter && options.db) {
    app.use('/api', express.json(), purchaseRoutes(options.db, adapter, options.now ?? (() => new Date()), simulator));
  }
  const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error instanceof ApiError) {
      res.status(error.status).json({ code: error.code, message: error.message });
    } else if (error instanceof ZodError || (error instanceof SyntaxError && 'body' in error)) {
      res.status(400).json({ code: 'INVALID_INPUT', message: 'მოთხოვნის მონაცემები არასწორია.' });
    } else {
      res.status(500).json({ code: 'INTERNAL_ERROR', message: 'სერვერის შეცდომა.' });
    }
  };
  app.use(handleError);
  return app;
}
