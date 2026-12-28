import type { AccessTokenPayload } from '../types/domain.js';

export interface ValidatedRequest {
  body?: unknown;
  params?: unknown;
  query?: unknown;
}

declare global {
  namespace Express {
    interface Request {
      requestId: string;
      user?: AccessTokenPayload;
      validated?: ValidatedRequest;
    }
  }
}

export {};
