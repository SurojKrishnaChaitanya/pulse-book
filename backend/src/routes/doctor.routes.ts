import { Router } from 'express';
import { createAvailabilityController } from '../controllers/availability.controller.js';
import { createDoctorController } from '../controllers/doctor.controller.js';
import type { AppEnv } from '../config/env.js';
import { createAuthenticateMiddleware } from '../middlewares/authenticate.js';
import { requireRole } from '../middlewares/requireRole.js';
import { validate } from '../middlewares/validate.js';
import type { AvailabilityService } from '../services/availability.service.js';
import type { DoctorService } from '../services/doctor.service.js';
import type { SlotService } from '../services/slot.service.js';
import {
  createOverrideBodySchema,
  createRuleBodySchema,
  listOverridesQuerySchema,
  overrideIdParamsSchema,
  ruleIdParamsSchema,
  updateRuleBodySchema,
} from '../validators/availability.validator.js';
import {
  doctorIdParamsSchema,
  getDoctorSlotsQuerySchema,
  listDoctorsQuerySchema,
  updateDoctorProfileBodySchema,
} from '../validators/doctor.validator.js';

export interface DoctorRouterDeps {
  env: AppEnv;
  doctorService: DoctorService;
  availabilityService: AvailabilityService;
  slotService: SlotService;
}

export function createDoctorRouter(deps: DoctorRouterDeps): Router {
  const router = Router();
  const authenticate = createAuthenticateMiddleware(deps.env.JWT_ACCESS_SECRET);
  const doctorController = createDoctorController(deps.doctorService, deps.slotService);
  const availabilityController = createAvailabilityController(deps.availabilityService);

  router.use(authenticate);

  router.get('/', validate({ query: listDoctorsQuerySchema }), doctorController.listDoctors);

  // Register /me/* routes before /:doctorId so Express never treats "me" as an ID.
  router.get('/me/profile', requireRole('DOCTOR'), doctorController.getMyProfile);
  router.put(
    '/me/profile',
    requireRole('DOCTOR'),
    validate({ body: updateDoctorProfileBodySchema }),
    doctorController.updateMyProfile,
  );

  router.get('/me/availability-rules', requireRole('DOCTOR'), availabilityController.listRules);
  router.post(
    '/me/availability-rules',
    requireRole('DOCTOR'),
    validate({ body: createRuleBodySchema }),
    availabilityController.createRule,
  );
  router.patch(
    '/me/availability-rules/:ruleId',
    requireRole('DOCTOR'),
    validate({ params: ruleIdParamsSchema, body: updateRuleBodySchema }),
    availabilityController.updateRule,
  );
  router.delete(
    '/me/availability-rules/:ruleId',
    requireRole('DOCTOR'),
    validate({ params: ruleIdParamsSchema }),
    availabilityController.deleteRule,
  );

  router.get(
    '/me/overrides',
    requireRole('DOCTOR'),
    validate({ query: listOverridesQuerySchema }),
    availabilityController.listOverrides,
  );
  router.post(
    '/me/overrides',
    requireRole('DOCTOR'),
    validate({ body: createOverrideBodySchema }),
    availabilityController.createOverrides,
  );
  router.delete(
    '/me/overrides/:overrideId',
    requireRole('DOCTOR'),
    validate({ params: overrideIdParamsSchema }),
    availabilityController.deleteOverride,
  );

  router.get(
    '/:doctorId',
    validate({ params: doctorIdParamsSchema }),
    doctorController.getDoctor,
  );
  router.get(
    '/:doctorId/slots',
    validate({ params: doctorIdParamsSchema, query: getDoctorSlotsQuerySchema }),
    doctorController.getSlots,
  );

  return router;
}
