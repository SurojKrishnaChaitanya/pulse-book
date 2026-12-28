import type { RequestHandler } from 'express';
import { AppError } from '../utils/AppError.js';

export const notFoundMiddleware: RequestHandler = (req, _res, next) => {
  next(new AppError(404, 'NOT_FOUND', `Route not found: ${req.method} ${req.originalUrl}`));
};
