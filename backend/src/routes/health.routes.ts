import { Router } from 'express';
import { createHealthController, type HealthDeps } from '../controllers/health.controller.js';

export function createHealthRouter(deps: HealthDeps): Router {
  const router = Router();
  const controller = createHealthController(deps);

  router.get('/health', controller.health);
  router.get('/ready', controller.ready);

  return router;
}
