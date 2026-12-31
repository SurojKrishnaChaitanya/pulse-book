import type {
  ApiSuccess,
  DoctorDto,
  OverrideDto,
  OverrideInput,
  OverrideResultDto,
  RuleDto,
  RuleInput,
  SlotsDto,
} from '../types/api';
import { http } from './http';

export async function listDoctorsApi(params?: {
  specialty?: string;
  cursor?: string;
  limit?: number;
}): Promise<{ data: DoctorDto[]; nextCursor: string | null }> {
  const res = await http.get<ApiSuccess<DoctorDto[]>>('/doctors', { params });
  return { data: res.data.data, nextCursor: res.data.meta.nextCursor ?? null };
}

export async function getDoctorApi(doctorId: string): Promise<DoctorDto> {
  const res = await http.get<ApiSuccess<DoctorDto>>(`/doctors/${doctorId}`);
  return res.data.data;
}

export async function getDoctorSlotsApi(
  doctorId: string,
  from: string,
  to: string,
): Promise<SlotsDto> {
  const res = await http.get<ApiSuccess<SlotsDto>>(`/doctors/${doctorId}/slots`, {
    params: { from, to },
  });
  return res.data.data;
}

export async function getMyDoctorProfileApi(): Promise<DoctorDto> {
  const res = await http.get<ApiSuccess<DoctorDto>>('/doctors/me/profile');
  return res.data.data;
}

export async function updateMyDoctorProfileApi(input: {
  timezone: string;
  specialty: string;
  bio: string;
}): Promise<DoctorDto> {
  const res = await http.put<ApiSuccess<DoctorDto>>('/doctors/me/profile', input);
  return res.data.data;
}

export async function listMyRulesApi(): Promise<RuleDto[]> {
  const res = await http.get<ApiSuccess<RuleDto[]>>('/doctors/me/availability-rules');
  return res.data.data;
}

export async function createMyRuleApi(input: RuleInput): Promise<RuleDto> {
  const res = await http.post<ApiSuccess<RuleDto>>('/doctors/me/availability-rules', input);
  return res.data.data;
}

export async function deleteMyRuleApi(ruleId: string): Promise<void> {
  await http.delete(`/doctors/me/availability-rules/${ruleId}`);
}

export async function listMyOverridesApi(from: string, to: string): Promise<OverrideDto[]> {
  const res = await http.get<ApiSuccess<OverrideDto[]>>('/doctors/me/overrides', {
    params: { from, to },
  });
  return res.data.data;
}

export async function createMyOverridesApi(input: OverrideInput): Promise<OverrideResultDto> {
  const res = await http.post<ApiSuccess<OverrideResultDto>>('/doctors/me/overrides', input);
  return res.data.data;
}

export async function deleteMyOverrideApi(overrideId: string): Promise<void> {
  await http.delete(`/doctors/me/overrides/${overrideId}`);
}
