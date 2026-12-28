import type { RequestHandler } from 'express';
import { Router } from 'express';
import { createAuthController } from '../controllers/auth.controller.js';
import type { AppEnv } from '../config/env.js';
import { createAuthenticateMiddleware } from '../middlewares/authenticate.js';
import { createCheckOriginMiddleware } from '../middlewares/checkOrigin.js';
import { validate } from '../middlewares/validate.js';
import type { AuthService } from '../services/auth.service.js';
import { loginBodySchema, registerBodySchema } from '../validators/auth.validator.js';

export interface AuthRouterDeps {
  authService: AuthService;
  env: AppEnv;
  authRateLimiter: RequestHandler;
}

export function createAuthRouter(deps: AuthRouterDeps): Router {
  const router = Router();
  const controller = createAuthController(deps.authService, deps.env);
  const authenticate = createAuthenticateMiddleware(deps.env.JWT_ACCESS_SECRET);
  const checkOrigin = createCheckOriginMiddleware(deps.env.CORS_ORIGINS);

  router.post(
    '/register',
    deps.authRateLimiter,
    validate({ body: registerBodySchema }),
    controller.register,
  );
  router.post(
    '/login',
    deps.authRateLimiter,
    validate({ body: loginBodySchema }),
    controller.login,
  );
  router.post('/refresh', deps.authRateLimiter, checkOrigin, controller.refresh);
  router.post('/logout', checkOrigin, controller.logout);
  router.get('/me', authenticate, controller.me);

  return router;
}
