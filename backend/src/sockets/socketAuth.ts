import type { Socket } from 'socket.io';
import type { AccessTokenPayload } from '../types/domain.js';
import { AppError } from '../utils/AppError.js';
import { verifyAccessToken } from '../utils/tokens.js';

export interface SocketData {
  user?: AccessTokenPayload;
}

export function createSocketAuthMiddleware(jwtAccessSecret: string) {
  return (socket: Socket, next: (err?: Error) => void): void => {
    const auth = socket.handshake.auth as { token?: unknown } | undefined;
    const token = typeof auth?.token === 'string' ? auth.token.trim() : '';
    if (token.length === 0) {
      next(new Error('UNAUTHENTICATED'));
      return;
    }
    try {
      const payload = verifyAccessToken(token, jwtAccessSecret);
      (socket.data as SocketData).user = payload;
      next();
    } catch (err) {
      if (err instanceof AppError) {
        next(new Error(err.code));
        return;
      }
      next(new Error('UNAUTHENTICATED'));
    }
  };
}
