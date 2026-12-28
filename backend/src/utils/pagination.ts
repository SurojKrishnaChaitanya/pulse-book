import { Types } from 'mongoose';
import { AppError } from './AppError.js';

export function encodeCursor(id: string): string {
  return Buffer.from(id, 'utf8').toString('base64url');
}

export function decodeObjectIdCursor(cursor: string | undefined): string | undefined {
  if (!cursor || cursor.trim().length === 0) {
    return undefined;
  }
  let decoded: string;
  try {
    decoded = Buffer.from(cursor, 'base64url').toString('utf8');
  } catch {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid pagination cursor.');
  }
  if (!Types.ObjectId.isValid(decoded) || new Types.ObjectId(decoded).toString() !== decoded) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid pagination cursor.');
  }
  return decoded;
}

export function paginateById<T extends { _id: Types.ObjectId }>(
  items: readonly T[],
  limit: number,
): { page: T[]; nextCursor: string | null } {
  if (items.length <= limit) {
    return { page: [...items], nextCursor: null };
  }
  const page = items.slice(0, limit);
  const last = page[page.length - 1];
  return {
    page,
    nextCursor: last ? encodeCursor(last._id.toString()) : null,
  };
}

export interface DateIdCursor {
  date: Date;
  id: string;
}

export function encodeDateIdCursor(date: Date, id: string): string {
  return Buffer.from(JSON.stringify({ t: date.toISOString(), id }), 'utf8').toString('base64url');
}

export function decodeDateIdCursor(cursor: string | undefined): DateIdCursor | undefined {
  if (!cursor || cursor.trim().length === 0) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid pagination cursor.');
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid pagination cursor.');
  }
  const record = parsed as { t?: unknown; id?: unknown };
  if (typeof record.t !== 'string' || typeof record.id !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid pagination cursor.');
  }
  const dateMs = Date.parse(record.t);
  if (Number.isNaN(dateMs) || !Types.ObjectId.isValid(record.id)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid pagination cursor.');
  }
  return { date: new Date(dateMs), id: record.id };
}

export function paginateByDateId<T extends { _id: Types.ObjectId }>(
  items: readonly T[],
  limit: number,
  getDate: (item: T) => Date,
): { page: T[]; nextCursor: string | null } {
  if (items.length <= limit) {
    return { page: [...items], nextCursor: null };
  }
  const page = items.slice(0, limit);
  const last = page[page.length - 1];
  return {
    page,
    nextCursor: last ? encodeDateIdCursor(getDate(last), last._id.toString()) : null,
  };
}
