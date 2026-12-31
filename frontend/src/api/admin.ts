import type {
  ApiSuccess,
  AuditLogDto,
  DoctorDto,
  MetricsDto,
  VerificationStatus,
} from '../types/api';
import { http } from './http';

export async function adminListDoctorsApi(params?: {
  status?: VerificationStatus;
  cursor?: string;
  limit?: number;
}): Promise<{ data: DoctorDto[]; nextCursor: string | null }> {
  const res = await http.get<ApiSuccess<DoctorDto[]>>('/admin/doctors', { params });
  return { data: res.data.data, nextCursor: res.data.meta.nextCursor ?? null };
}

export async function adminVerifyDoctorApi(input: {
  doctorId: string;
  status: VerificationStatus;
  reason?: string;
}): Promise<DoctorDto> {
  const body: { status: VerificationStatus; reason?: string } = { status: input.status };
  if (input.reason && input.reason.trim().length > 0) {
    body.reason = input.reason.trim();
  }
  const res = await http.patch<ApiSuccess<DoctorDto>>(
    `/admin/doctors/${input.doctorId}/verification`,
    body,
  );
  return res.data.data;
}

export async function adminListAuditLogsApi(params?: {
  entityType?: string;
  entityId?: string;
  action?: string;
  actorId?: string;
  cursor?: string;
  limit?: number;
}): Promise<{ data: AuditLogDto[]; nextCursor: string | null }> {
  const res = await http.get<ApiSuccess<AuditLogDto[]>>('/admin/audit-logs', { params });
  return { data: res.data.data, nextCursor: res.data.meta.nextCursor ?? null };
}

export async function adminGetMetricsApi(params?: {
  from?: string;
  to?: string;
}): Promise<MetricsDto> {
  const res = await http.get<ApiSuccess<MetricsDto>>('/admin/metrics', { params });
  return res.data.data;
}
