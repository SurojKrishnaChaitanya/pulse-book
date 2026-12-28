import type { RequestHandler } from 'express';
import { Router } from 'express';
import type { AppEnv } from '../config/env.js';
import type { AuthService } from '../services/auth.service.js';
import { createAuthRouter } from './auth.routes.js';

export interface ApiRouterDeps {
  env: AppEnv;
  authService: AuthService;
  authRateLimiter: RequestHandler;
}

export function createApiRouter(deps: ApiRouterDeps): Router {
  const router = Router();

  router.use(
    '/auth',
    createAuthRouter({
      authService: deps.authService,
      env: deps.env,
      authRateLimiter: deps.authRateLimiter,
    }),
  );

  return router;
}
