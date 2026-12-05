import { Prisma } from '@prisma/client';
import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { AppError, isAppError } from '../../lib/errors';
import { logger } from '../../lib/logger';

interface ErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
    requestId?: string;
  };
}

function send(res: Response, status: number, body: ErrorBody): void {
  res.status(status).json(body);
}

export function notFoundHandler(req: Request, res: Response): void {
  send(res, 404, {
    error: {
      code: 'NOT_FOUND',
      message: `No route for ${req.method} ${req.path}`,
      requestId: res.locals.requestId as string | undefined,
    },
  });
}

export function errorHandler(error: unknown, req: Request, res: Response, _next: NextFunction): void {
  const requestId = res.locals.requestId as string | undefined;

  if (error instanceof ZodError) {
    send(res, 400, {
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Request validation failed',
        details: error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
        requestId,
      },
    });
    return;
  }

  if (isAppError(error)) {
    send(res, error.statusCode, {
      error: {
        code: error.code,
        message: error.message,
        ...(error.details !== undefined ? { details: error.details } : {}),
        requestId,
      },
    });
    return;
  }

  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P2002') {
      send(res, 409, {
        error: {
          code: 'CONFLICT',
          message: 'The request conflicts with an existing resource',
          requestId,
        },
      });
      return;
    }
    if (error.code === 'P2025') {
      send(res, 404, {
        error: { code: 'NOT_FOUND', message: 'Resource not found', requestId },
      });
      return;
    }
    if (error.code === 'P2003') {
      send(res, 409, {
        error: {
          code: 'RELATIONSHIP_CONFLICT',
          message: 'The request violates a relationship constraint',
          requestId,
        },
      });
      return;
    }
  }

  const maybeBodyError = error as { type?: string; status?: number };
  if (maybeBodyError.type === 'entity.too.large') {
    send(res, 413, {
      error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body exceeds the configured limit', requestId },
    });
    return;
  }
  if (error instanceof SyntaxError && maybeBodyError.status === 400) {
    send(res, 400, {
      error: { code: 'INVALID_JSON', message: 'Request body is not valid JSON', requestId },
    });
    return;
  }

  logger.error({ err: error, requestId, path: req.originalUrl.split('?')[0] }, 'unhandled request error');
  send(res, 500, {
    error: {
      code: 'INTERNAL_ERROR',
      message: 'An internal error occurred',
      requestId,
    },
  });
}

export function isKnownAppError(error: unknown): error is AppError {
  return isAppError(error);
}
