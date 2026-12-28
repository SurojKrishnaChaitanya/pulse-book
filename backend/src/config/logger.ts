import pino from 'pino';
import type { LoggerOptions } from 'pino';
import { getRequestId } from '../utils/asyncContext.js';

export interface CreateLoggerOptions {
  level: string;
  nodeEnv: 'development' | 'test' | 'production';
}

export function createLogger(opts: CreateLoggerOptions) {
  const options: LoggerOptions = {
    level: opts.level,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'res.headers["set-cookie"]',
        '*.password',
        '*.passwordHash',
        '*.accessToken',
        '*.refreshToken',
        '*.token',
        '*.tokenHash',
        'authorization',
        'cookie',
        'password',
        'token',
      ],
      censor: '[REDACTED]',
    },
    mixin() {
      const requestId = getRequestId();
      return requestId ? { requestId } : {};
    },
  };

  if (opts.nodeEnv === 'development') {
    options.transport = {
      target: 'pino-pretty',
      options: {
        colorize: true,
        translateTime: 'SYS:standard',
        ignore: 'pid,hostname',
      },
    };
  }

  return pino(options);
}

export type AppLogger = ReturnType<typeof createLogger>;
