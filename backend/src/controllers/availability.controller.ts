import type { RequestHandler } from 'express';
import type { AvailabilityService } from '../services/availability.service.js';
import { AppError } from '../utils/AppError.js';
import { sendSuccess } from '../utils/apiResponse.js';
import type {
  CreateOverrideBody,
  CreateRuleBody,
  ListOverridesQuery,
  OverrideIdParams,
  RuleIdParams,
  UpdateRuleBody,
} from '../validators/availability.validator.js';

export function createAvailabilityController(availabilityService: AvailabilityService) {
  const listRules: RequestHandler = async (req, res) => {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.');
    }
    const rules = await availabilityService.listRules(req.user.sub);
    sendSuccess(res, 200, rules, { requestId: req.requestId });
  };

  const createRule: RequestHandler = async (req, res) => {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.');
    }
    const body = req.validated?.body as CreateRuleBody;
    const rule = await availabilityService.createRule(req.user.sub, body);
    sendSuccess(res, 201, rule, { requestId: req.requestId });
  };

  const updateRule: RequestHandler = async (req, res) => {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.');
    }
    const params = req.validated?.params as RuleIdParams;
    const body = req.validated?.body as UpdateRuleBody;
    const rule = await availabilityService.updateRule(req.user.sub, params.ruleId, body);
    sendSuccess(res, 200, rule, { requestId: req.requestId });
  };

  const deleteRule: RequestHandler = async (req, res) => {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.');
    }
    const params = req.validated?.params as RuleIdParams;
    await availabilityService.deleteRule(req.user.sub, params.ruleId);
    res.status(204).send();
  };

  const listOverrides: RequestHandler = async (req, res) => {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.');
    }
    const query = req.validated?.query as ListOverridesQuery;
    const overrides = await availabilityService.listOverrides(req.user.sub, query);
    sendSuccess(res, 200, overrides, { requestId: req.requestId });
  };

  const createOverrides: RequestHandler = async (req, res) => {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.');
    }
    const body = req.validated?.body as CreateOverrideBody;
    const result = await availabilityService.createOverrides(req.user.sub, body);
    sendSuccess(res, 201, result, { requestId: req.requestId });
  };

  const deleteOverride: RequestHandler = async (req, res) => {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.');
    }
    const params = req.validated?.params as OverrideIdParams;
    await availabilityService.deleteOverride(req.user.sub, params.overrideId);
    res.status(204).send();
  };

  return {
    listRules,
    createRule,
    updateRule,
    deleteRule,
    listOverrides,
    createOverrides,
    deleteOverride,
  };
}
