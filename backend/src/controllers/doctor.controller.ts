import type { RequestHandler } from 'express';
import type { DoctorService } from '../services/doctor.service.js';
import type { SlotService } from '../services/slot.service.js';
import { AppError } from '../utils/AppError.js';
import { sendSuccess } from '../utils/apiResponse.js';
import type {
  DoctorIdParams,
  GetDoctorSlotsQuery,
  ListDoctorsQuery,
  UpdateDoctorProfileBody,
} from '../validators/doctor.validator.js';

export function createDoctorController(doctorService: DoctorService, slotService: SlotService) {
  const listDoctors: RequestHandler = async (req, res) => {
    const query = req.validated?.query as ListDoctorsQuery;
    const { doctors, nextCursor } = await doctorService.listVerifiedDoctors(query);
    sendSuccess(res, 200, doctors, { requestId: req.requestId, nextCursor });
  };

  const getDoctor: RequestHandler = async (req, res) => {
    const params = req.validated?.params as DoctorIdParams;
    const doctor = await doctorService.getVerifiedDoctor(params.doctorId);
    sendSuccess(res, 200, doctor, { requestId: req.requestId });
  };

  const getMyProfile: RequestHandler = async (req, res) => {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.');
    }
    const doctor = await doctorService.getOwnProfile(req.user.sub);
    sendSuccess(res, 200, doctor, { requestId: req.requestId });
  };

  const updateMyProfile: RequestHandler = async (req, res) => {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.');
    }
    const body = req.validated?.body as UpdateDoctorProfileBody;
    const doctor = await doctorService.updateOwnProfile(req.user.sub, body);
    sendSuccess(res, 200, doctor, { requestId: req.requestId });
  };

  const getSlots: RequestHandler = async (req, res) => {
    const params = req.validated?.params as DoctorIdParams;
    const query = req.validated?.query as GetDoctorSlotsQuery;
    const result = await slotService.getAvailableSlots(
      params.doctorId,
      new Date(query.from),
      new Date(query.to),
    );
    sendSuccess(res, 200, result, { requestId: req.requestId });
  };

  return {
    listDoctors,
    getDoctor,
    getMyProfile,
    updateMyProfile,
    getSlots,
  };
}
