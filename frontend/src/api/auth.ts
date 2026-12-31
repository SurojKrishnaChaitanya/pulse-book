import type { ApiSuccess, AuthDto, RegisterInput, UserDto } from '../types/api';
import { http, setAccessToken } from './http';

export async function registerApi(input: RegisterInput): Promise<AuthDto> {
  const res = await http.post<ApiSuccess<AuthDto>>('/auth/register', input);
  setAccessToken(res.data.data.accessToken);
  return res.data.data;
}

export async function loginApi(input: { email: string; password: string }): Promise<AuthDto> {
  const res = await http.post<ApiSuccess<AuthDto>>('/auth/login', input);
  setAccessToken(res.data.data.accessToken);
  return res.data.data;
}

export async function logoutApi(): Promise<void> {
  try {
    await http.post('/auth/logout');
  } finally {
    setAccessToken(null);
  }
}

export async function getMeApi(): Promise<UserDto> {
  const res = await http.get<ApiSuccess<UserDto>>('/auth/me');
  return res.data.data;
}
