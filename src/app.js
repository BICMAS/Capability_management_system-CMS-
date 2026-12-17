import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { pinoHttp } from 'pino-http';
import { randomUUID } from 'node:crypto';

import { logger } from './lib/logger.js';
import { apiRouter } from './routes/index.js';
import { aiRouter } from './modules/ai/ai.routes.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { audit } from './middleware/audit.js';

export function createApp() {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(
    pinoHttp({
      logger,
      genReqId: (req, res) => {
        const id = req.headers['x-request-id'] || randomUUID();
        res.setHeader('x-request-id', id);
        return id;
      },
      // Keep request logs compact: no headers, just what is needed to trace a call.
      serializers: {
        req: (req) => ({ id: req.id, method: req.method, url: req.url }),
        res: (res) => ({ statusCode: res.statusCode }),
      },
      customLogLevel: (_req, res, err) =>
        err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
    }),
  );
  app.use(helmet());
  // Allow requests from any origin. Credentials (cookies) are not allowed with a wildcard,
  // so clients authenticate with an Authorization header instead.
  app.use(cors({ origin: '*' }));
  app.use(express.json({ limit: '1mb' }));
  app.use(audit); // who changed what, and sign-in attempts (written after each response)

  app.use('/api/v1', apiRouter);
  app.use('/api/ai/v1', aiRouter); // read-only data for the AI service

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
