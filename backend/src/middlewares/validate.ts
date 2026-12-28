import type { RequestHandler } from 'express';
import type { z } from 'zod';
import type { ValidatedRequest } from '../types/express.d.js';

export interface ValidationSchemas {
  body?: z.ZodType;
  params?: z.ZodType;
  query?: z.ZodType;
}

export const validate =
  (schemas: ValidationSchemas): RequestHandler =>
  (req, _res, next) => {
    const validated: ValidatedRequest = {};
    if (schemas.body) {
      validated.body = schemas.body.parse(req.body ?? {});
    }
    if (schemas.params) {
      validated.params = schemas.params.parse(req.params);
    }
    if (schemas.query) {
      // Express 5 exposes req.query as a read-only getter; never reassign it.
      validated.query = schemas.query.parse(req.query);
    }
    req.validated = validated;
    next();
  };
