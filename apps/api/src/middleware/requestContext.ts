import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { logger } from '../logger.js';

export interface MetricsState {
  requestsTotal: number;
  requestsErrors: number;
  byStatus: Record<string, number>;
  startedAt: string;
}

export const metricsState: MetricsState = {
  requestsTotal: 0,
  requestsErrors: 0,
  byStatus: {},
  startedAt: new Date().toISOString(),
};

declare global {
  namespace Express {
    interface Request {
      requestId: string;
      rawBody?: Buffer;
    }
  }
}

export function requestContextMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.header('x-request-id');
  const requestId = incoming && incoming.length <= 120 ? incoming : crypto.randomUUID();
  req.requestId = requestId;
  res.setHeader('x-request-id', requestId);

  const start = Date.now();
  res.on('finish', () => {
    const durationMs = Date.now() - start;
    metricsState.requestsTotal += 1;
    const bucket = `${Math.floor(res.statusCode / 100)}xx`;
    metricsState.byStatus[bucket] = (metricsState.byStatus[bucket] ?? 0) + 1;
    if (res.statusCode >= 500) metricsState.requestsErrors += 1;

    logger.info('http_request', {
      requestId,
      method: req.method,
      path: req.originalUrl,
      statusCode: res.statusCode,
      durationMs,
    });
  });

  next();
}
