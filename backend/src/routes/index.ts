import type { RequestHandler } from 'express';
import { Router } from 'express';
import type { AppEnv } from '../config/env.js';
import type { AuthService } from '../services/auth.service.js';
import type { AvailabilityService } from '../services/availability.service.js';
import type { DoctorService } from '../services/doctor.service.js';
import type { SlotService } from '../services/slot.service.js';
import { createAdminRouter } from './admin.routes.js';
import { createAuthRouter } from './auth.routes.js';
import { createDoctorRouter } from './doctor.routes.js';

export interface ApiRouterDeps {
  env: AppEnv;
  authService: AuthService;
  doctorService: DoctorService;
  availabilityService: AvailabilityService;
  slotService: SlotService;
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

  router.use(
    '/doctors',
    createDoctorRouter({
      env: deps.env,
      doctorService: deps.doctorService,
      availabilityService: deps.availabilityService,
      slotService: deps.slotService,
    }),
  );

  router.use(
    '/admin',
    createAdminRouter({
      env: deps.env,
      doctorService: deps.doctorService,
    }),
  );

  return router;
}
