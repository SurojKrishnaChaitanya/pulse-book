import type { RequestHandler } from 'express';
import { AppError } from '../utils/AppError.js';

export function createCheckOriginMiddleware(allowedOrigins: readonly string[]): RequestHandler {
  const allowSet = new Set(allowedOrigins);

  return (req, _res, next) => {
    const origin = req.header('origin');
    if (origin) {
      if (!allowSet.has(origin)) {
        next(new AppError(403, 'FORBIDDEN', 'Origin is not allowed.'));
        return;
      }
      next();
      return;
    }

    const referer = req.header('referer');
    if (referer) {
      try {
        const refererOrigin = new URL(referer).origin;
        if (!allowSet.has(refererOrigin)) {
          next(new AppError(403, 'FORBIDDEN', 'Origin is not allowed.'));
          return;
        }
      } catch {
        next(new AppError(403, 'FORBIDDEN', 'Origin is not allowed.'));
        return;
      }
    }

    next();
  };
}
