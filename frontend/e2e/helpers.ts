import { randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';

export const E2E_API = 'http://localhost:4010/api/v1';
export const E2E_ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? 'admin@e2e.pulsebook.local';
export const E2E_ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? 'E2eAdminPass123!';

interface AuthPayload {
  user: { id: string; email: string; fullName: string; role: string; timezone: string };
  accessToken: string;
}

export async function loginAdminApi(request: APIRequestContext): Promise<string> {
  const res = await request.post(`${E2E_API}/auth/login`, {
    data: { email: E2E_ADMIN_EMAIL, password: E2E_ADMIN_PASSWORD },
  });
  if (!res.ok()) {
    throw new Error(`Admin login failed: ${res.status()}`);
  }
  const body = (await res.json()) as { data: AuthPayload };
  return body.data.accessToken;
}

export async function createPatientApi(
  request: APIRequestContext,
  opts?: { fullName?: string; timezone?: string },
): Promise<{ id: string; email: string; password: string; token: string }> {
  const sfx = randomUUID().slice(0, 8);
  const email = `pat-${sfx}@e2e.local`;
  const password = 'PatientPassword123!';
  const res = await request.post(`${E2E_API}/auth/register`, {
    data: {
      email,
      password,
      fullName: opts?.fullName ?? `Patient ${sfx}`,
      role: 'PATIENT',
      timezone: opts?.timezone ?? 'UTC',
    },
  });
  if (!res.ok()) {
    throw new Error(`Patient register failed: ${res.status()}`);
  }
  const body = (await res.json()) as { data: AuthPayload };
  return { id: body.data.user.id, email, password, token: body.data.accessToken };
}

export async function createDoctorApi(
  request: APIRequestContext,
  opts?: {
    fullName?: string;
    timezone?: string;
    specialty?: string;
    verify?: boolean;
    withMondayRule?: boolean;
    withDailyRule?: boolean;
  },
): Promise<{ id: string; email: string; password: string; token: string }> {
  const sfx = randomUUID().slice(0, 8);
  const email = `doc-${sfx}@e2e.local`;
  const password = 'DoctorPassword123!';
  const res = await request.post(`${E2E_API}/auth/register`, {
    data: {
      email,
      password,
      fullName: opts?.fullName ?? `Dr. E2E ${sfx}`,
      role: 'DOCTOR',
      timezone: opts?.timezone ?? 'UTC',
      specialty: opts?.specialty ?? 'Cardiology',
    },
  });
  if (!res.ok()) {
    throw new Error(`Doctor register failed: ${res.status()}`);
  }
  const body = (await res.json()) as { data: AuthPayload };
  const docId = body.data.user.id;
  const docToken = body.data.accessToken;

  if (opts?.verify !== false) {
    const adminToken = await loginAdminApi(request);
    const vRes = await request.patch(`${E2E_API}/admin/doctors/${docId}/verification`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: { status: 'VERIFIED', reason: 'E2E setup' },
    });
    if (!vRes.ok()) {
      throw new Error(`Verify doctor failed: ${vRes.status()}`);
    }
  }

  if (opts?.withMondayRule) {
    await request.post(`${E2E_API}/doctors/me/availability-rules`, {
      headers: { Authorization: `Bearer ${docToken}` },
      data: {
        dayOfWeek: 1,
        startTime: '09:00',
        endTime: '12:00',
        slotDurationMinutes: 30,
        bufferMinutes: 10,
      },
    });
  } else if (opts?.withDailyRule !== false) {
    for (let dow = 0; dow < 7; dow += 1) {
      await request.post(`${E2E_API}/doctors/me/availability-rules`, {
        headers: { Authorization: `Bearer ${docToken}` },
        data: {
          dayOfWeek: dow,
          startTime: '00:00',
          endTime: '23:30',
          slotDurationMinutes: 30,
          bufferMinutes: 0,
        },
      });
    }
  }

  return { id: docId, email, password, token: docToken };
}
