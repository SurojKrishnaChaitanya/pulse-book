import { Router } from 'express';
import { createAdminController } from '../controllers/admin.controller.js';
import type { AppEnv } from '../config/env.js';
import { createAuthenticateMiddleware } from '../middlewares/authenticate.js';
import { requireRole } from '../middlewares/requireRole.js';
import { validate } from '../middlewares/validate.js';
import type { AdminService } from '../services/admin.service.js';
import type { DoctorService } from '../services/doctor.service.js';
import {
  adminAuditLogsQuerySchema,
  adminListDoctorsQuerySchema,
  adminMetricsQuerySchema,
  adminVerifyDoctorBodySchema,
} from '../validators/admin.validator.js';
import { doctorIdParamsSchema } from '../validators/doctor.validator.js';

export interface AdminRouterDeps {
  env: AppEnv;
  doctorService: DoctorService;
  adminService: AdminService;
}

export function createAdminRouter(deps: AdminRouterDeps): Router {
  const router = Router();
  const authenticate = createAuthenticateMiddleware(deps.env.JWT_ACCESS_SECRET);
  const controller = createAdminController(deps.doctorService, deps.adminService);

  router.use(authenticate, requireRole('ADMIN'));

  router.get(
    '/doctors',
    validate({ query: adminListDoctorsQuerySchema }),
    controller.listDoctors,
  );
  router.patch(
    '/doctors/:doctorId/verification',
    validate({ params: doctorIdParamsSchema, body: adminVerifyDoctorBodySchema }),
    controller.updateDoctorVerification,
  );
  router.get(
    '/audit-logs',
    validate({ query: adminAuditLogsQuerySchema }),
    controller.listAuditLogs,
  );
  router.get(
    '/metrics',
    validate({ query: adminMetricsQuerySchema }),
    controller.getMetrics,
  );

  return router;
}
