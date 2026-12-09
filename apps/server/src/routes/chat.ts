import type { RequestHandler } from 'express';
import { z } from 'zod';
import type { ShoppingAgent } from '../agent/agent.js';
import { ApiError } from './errors.js';

const chatInput = z.strictObject({
  sessionId: z.string().trim().min(1).max(128),
  message: z.string().trim().min(1).max(2000),
});

export function chatRoute(agent?: ShoppingAgent): RequestHandler {
  return async (req, res) => {
    const { sessionId, message } = chatInput.parse(req.body);
    if (!agent) throw new ApiError(503, 'CHAT_UNAVAILABLE', 'ჩატი დროებით მიუწვდომელია.');
    res.json(await agent.chat(sessionId, message));
  };
}
