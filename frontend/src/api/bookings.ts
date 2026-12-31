import type { ApiSuccess, BookingDto, BookingStatus } from '../types/api';
import { http } from './http';

function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

export async function holdBookingApi(input: {
  doctorId: string;
  startTime: string;
  idempotencyKey?: string;
}): Promise<BookingDto> {
  const key = input.idempotencyKey ?? newIdempotencyKey();
  const res = await http.post<ApiSuccess<BookingDto>>(
    '/bookings/hold',
    { doctorId: input.doctorId, startTime: input.startTime },
    { headers: { 'Idempotency-Key': key } },
  );
  return res.data.data;
}

export async function confirmBookingApi(input: {
  bookingId: string;
  visitReason?: string;
  idempotencyKey?: string;
}): Promise<BookingDto> {
  const key = input.idempotencyKey ?? newIdempotencyKey();
  const body =
    input.visitReason && input.visitReason.trim().length > 0
      ? { visitReason: input.visitReason.trim() }
      : {};
  const res = await http.post<ApiSuccess<BookingDto>>(
    `/bookings/${input.bookingId}/confirm`,
    body,
    { headers: { 'Idempotency-Key': key } },
  );
  return res.data.data;
}

export async function cancelBookingApi(input: {
  bookingId: string;
  reason?: string;
}): Promise<BookingDto> {
  const body =
    input.reason && input.reason.trim().length > 0 ? { reason: input.reason.trim() } : {};
  const res = await http.post<ApiSuccess<BookingDto>>(`/bookings/${input.bookingId}/cancel`, body);
  return res.data.data;
}

export async function completeBookingApi(bookingId: string): Promise<BookingDto> {
  const res = await http.post<ApiSuccess<BookingDto>>(`/bookings/${bookingId}/complete`);
  return res.data.data;
}

export async function markNoShowApi(bookingId: string): Promise<BookingDto> {
  const res = await http.post<ApiSuccess<BookingDto>>(`/bookings/${bookingId}/no-show`);
  return res.data.data;
}

export async function listBookingsApi(params?: {
  status?: BookingStatus;
  from?: string;
  to?: string;
  cursor?: string;
  limit?: number;
}): Promise<{ data: BookingDto[]; nextCursor: string | null }> {
  const res = await http.get<ApiSuccess<BookingDto[]>>('/bookings', { params });
  return { data: res.data.data, nextCursor: res.data.meta.nextCursor ?? null };
}
