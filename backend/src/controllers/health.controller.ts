import type { RequestHandler } from 'express';
import { sendError, sendSuccess } from '../utils/apiResponse.js';

export interface HealthDeps {
  checkMongo: () => Promise<boolean>;
  checkRedis: () => Promise<boolean>;
}

export function createHealthController(deps: HealthDeps) {
  const health: RequestHandler = (req, res) => {
    sendSuccess(res, 200, { status: 'ok' }, { requestId: req.requestId });
  };

  const ready: RequestHandler = async (req, res) => {
    const [mongoOk, redisOk] = await Promise.all([deps.checkMongo(), deps.checkRedis()]);
    const checks = {
      mongo: mongoOk ? 'up' : 'down',
      redis: redisOk ? 'up' : 'down',
    };

    if (!mongoOk || !redisOk) {
      sendError(
        res,
        503,
        'SERVICE_UNAVAILABLE',
        'One or more dependencies are unavailable.',
        req.requestId,
        Object.entries(checks)
          .filter(([, status]) => status === 'down')
          .map(([service]) => ({ field: service, message: `${service} is unreachable` })),
      );
      return;
    }

    sendSuccess(res, 200, { status: 'ready', dependencies: checks }, { requestId: req.requestId });
  };

  return { health, ready };
}
