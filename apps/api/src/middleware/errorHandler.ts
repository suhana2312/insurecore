import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { AppError } from '../errors.js';
import { logger } from '../logger.js';

function getPgCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err && typeof (err as { code: unknown }).code === 'string') {
    return (err as { code: string }).code;
  }
  return undefined;
}

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  const requestId = req.requestId || 'unknown';

  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
        details: err.details,
        requestId,
      },
    });
    return;
  }

  if (err instanceof ZodError) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid request input',
        details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        requestId,
      },
    });
    return;
  }

  const pgCode = getPgCode(err);
  if (pgCode === '23505') {
    const constraint = (err as { constraint?: string }).constraint ?? '';
    res.status(409).json({
      error: {
        code: 'DUPLICATE_RESOURCE',
        message: constraint.includes('settlement')
          ? 'A settlement has already been initiated or paid for this claim.'
          : constraint.includes('approval')
          ? 'This claim has already received a final approval.'
          : constraint.includes('fingerprint')
          ? 'A duplicate active claim already exists for this policy, incident date, loss type, and amount.'
          : 'A resource with this unique identifier or idempotency key already exists.',
        requestId,
      },
    });
    return;
  }

  if (pgCode === '23514' || pgCode === '22P02' || pgCode === '23503') {
    res.status(422).json({
      error: {
        code: 'DATA_INTEGRITY_VIOLATION',
        message: 'Request violates a domain or referential integrity constraint.',
        requestId,
      },
    });
    return;
  }

  if (pgCode === '55000') {
    res.status(403).json({
      error: {
        code: 'IMMUTABLE_RECORD',
        message: 'This record is immutable and cannot be modified or deleted.',
        requestId,
      },
    });
    return;
  }

  logger.error('unhandled_api_error', {
    requestId,
    path: req.originalUrl,
    method: req.method,
    errorName: err instanceof Error ? err.name : 'UnknownError',
    errorMessage: err instanceof Error ? err.message : String(err),
  });

  // Never expose stack traces or sensitive internals to clients
  res.status(500).json({
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected error occurred. Please reference the requestId when contacting support.',
      requestId,
    },
  });
}

export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>
) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}
