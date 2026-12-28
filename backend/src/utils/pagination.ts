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
