import type { RequestHandler } from 'express';
import { AppError } from '../utils/AppError.js';
import { verifyAccessToken } from '../utils/tokens.js';

export function createAuthenticateMiddleware(jwtAccessSecret: string): RequestHandler {
  return (req, _res, next) => {
    const header = req.header('authorization');
    if (!header || !header.startsWith('Bearer ')) {
      next(new AppError(401, 'UNAUTHENTICATED', 'Authentication token is required.'));
      return;
    }
    const token = header.slice('Bearer '.length).trim();
    if (token.length === 0) {
      next(new AppError(401, 'UNAUTHENTICATED', 'Authentication token is required.'));
      return;
    }
    try {
      req.user = verifyAccessToken(token, jwtAccessSecret);
      next();
    } catch (err) {
      next(err);
    }
  };
}
