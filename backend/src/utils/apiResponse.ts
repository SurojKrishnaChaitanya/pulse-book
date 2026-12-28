import type { Response } from 'express';
import type { ErrorCode, ErrorDetail } from './AppError.js';

export interface SuccessMeta {
  requestId: string;
  nextCursor?: string | null;
}

export interface SuccessEnvelope<T> {
  success: true;
  data: T;
  meta: SuccessMeta;
}

export interface ErrorEnvelope {
  success: false;
  error: {
    code: ErrorCode;
    message: string;
    details: ErrorDetail[];
  };
  meta: {
    requestId: string;
  };
}

export function sendSuccess<T>(
  res: Response,
  status: number,
  data: T,
  meta: { requestId: string; nextCursor?: string | null },
): void {
  const envelopeMeta: SuccessMeta = {
    requestId: meta.requestId,
  };
  if (meta.nextCursor !== undefined) {
    envelopeMeta.nextCursor = meta.nextCursor;
  }
  const body: SuccessEnvelope<T> = {
    success: true,
    data,
    meta: envelopeMeta,
  };
  res.status(status).json(body);
}

export function sendError(
  res: Response,
  status: number,
  code: ErrorCode,
  message: string,
  requestId: string,
  details: ErrorDetail[] = [],
): void {
  const body: ErrorEnvelope = {
    success: false,
    error: {
      code,
      message,
      details,
    },
    meta: {
      requestId,
    },
  };
  res.status(status).json(body);
}
