import type { RequestHandler } from 'express';
import type { AdminService } from '../services/admin.service.js';
import type { DoctorService } from '../services/doctor.service.js';
import { AppError } from '../utils/AppError.js';
import { sendSuccess } from '../utils/apiResponse.js';
import type {
  AdminAuditLogsQuery,
  AdminListDoctorsQuery,
  AdminMetricsQuery,
  AdminVerifyDoctorBody,
} from '../validators/admin.validator.js';
import type { DoctorIdParams } from '../validators/doctor.validator.js';

export function createAdminController(doctorService: DoctorService, adminService: AdminService) {
  const listDoctors: RequestHandler = async (req, res) => {
    const query = req.validated?.query as AdminListDoctorsQuery;
    const { doctors, nextCursor } = await doctorService.adminListDoctors(query);
    sendSuccess(res, 200, doctors, { requestId: req.requestId, nextCursor });
  };

  const updateDoctorVerification: RequestHandler = async (req, res) => {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.');
    }
    const params = req.validated?.params as DoctorIdParams;
    const body = req.validated?.body as AdminVerifyDoctorBody;
    const doctor = await doctorService.adminUpdateVerification(req.user.sub, params.doctorId, body);
    sendSuccess(res, 200, doctor, { requestId: req.requestId });
  };

  const listAuditLogs: RequestHandler = async (req, res) => {
    const query = req.validated?.query as AdminAuditLogsQuery;
    const { logs, nextCursor } = await adminService.listAuditLogs(query);
    sendSuccess(res, 200, logs, { requestId: req.requestId, nextCursor });
  };

  const getMetrics: RequestHandler = async (req, res) => {
    const query = req.validated?.query as AdminMetricsQuery;
    const metrics = await adminService.getMetrics(query);
    sendSuccess(res, 200, metrics, { requestId: req.requestId });
  };

  return {
    listDoctors,
    updateDoctorVerification,
    listAuditLogs,
    getMetrics,
  };
}
