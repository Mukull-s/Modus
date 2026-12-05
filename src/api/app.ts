import express from 'express';
import type { Express } from 'express';
import { getEnv } from '../config/env';
import { callsRouter } from './routes/calls';
import { auditsRouter } from './routes/audits';
import { policiesRouter } from './routes/policies';
import { reviewsRouter } from './routes/reviews';
import { healthRouter } from './routes/health';
import { requestIdMiddleware } from './middleware/requestId';
import { requestLoggerMiddleware } from './middleware/requestLogger';
import { errorHandler, notFoundHandler } from './middleware/error';

export function createApp(): Express {
  const env = getEnv();
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(requestIdMiddleware);
  app.use(requestLoggerMiddleware);
  app.use(express.json({ limit: env.MAX_REQUEST_BYTES, strict: true }));
  app.use((_req, res, next) => {
    res.setHeader('cache-control', 'no-store');
    next();
  });

  app.use('/api/v1/health', healthRouter);
  app.use('/api/v1/calls', callsRouter);
  app.use('/api/v1/audits', auditsRouter);
  app.use('/api/v1/policies', policiesRouter);
  app.use('/api/v1/reviews', reviewsRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
