import axios, { type AxiosInstance, type InternalAxiosRequestConfig } from 'axios';
import type { ApiSuccess, AuthDto } from '../types/api';
import { toApiError } from '../lib/errors';

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '/api/v1';

// Access token lives in memory only — never written to localStorage or sessionStorage.
let accessToken: string | null = null;
let refreshPromise: Promise<AuthDto | null> | null = null;
let onSessionRefreshed: ((auth: AuthDto | null) => void) | null = null;

export function getAccessToken(): string | null {
  return accessToken;
}

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

export function setSessionListener(listener: ((auth: AuthDto | null) => void) | null): void {
  onSessionRefreshed = listener;
}

export function resetRefreshStateForTests(): void {
  accessToken = null;
  refreshPromise = null;
  onSessionRefreshed = null;
}

interface RetriableRequestConfig extends InternalAxiosRequestConfig {
  _retried?: boolean;
}

export const rawRefreshClient: AxiosInstance = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: true,
  headers: { 'Content-Type': 'application/json' },
});

async function runLockedRefresh(): Promise<AuthDto | null> {
  const execute = async (): Promise<AuthDto | null> => {
    try {
      const res = await rawRefreshClient.post<ApiSuccess<AuthDto>>('/auth/refresh');
      const auth = res.data.data;
      accessToken = auth.accessToken;
      onSessionRefreshed?.(auth);
      return auth;
    } catch {
      accessToken = null;
      onSessionRefreshed?.(null);
      return null;
    }
  };

  // Coordinate refresh across tabs using the Web Locks API when supported.
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  if (nav && 'locks' in nav && nav.locks) {
    return nav.locks.request('pulsebook-auth-refresh', execute);
  }
  return execute();
}

export function refreshAccessToken(): Promise<AuthDto | null> {
  if (!refreshPromise) {
    refreshPromise = runLockedRefresh().finally(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
}

export const http: AxiosInstance = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: true,
  headers: { 'Content-Type': 'application/json' },
});

http.interceptors.request.use((config) => {
  if (accessToken) {
    config.headers.set('Authorization', `Bearer ${accessToken}`);
  }
  return config;
});

http.interceptors.response.use(
  (response) => response,
  async (error: unknown) => {
    if (!axios.isAxiosError(error) || !error.config) {
      return Promise.reject(toApiError(error));
    }

    const originalConfig = error.config as RetriableRequestConfig;
    const status = error.response?.status;
    const url = originalConfig.url ?? '';
    const isAuthRoute =
      url.includes('/auth/login') ||
      url.includes('/auth/register') ||
      url.includes('/auth/refresh') ||
      url.includes('/auth/logout');

    if (status === 401 && !originalConfig._retried && !isAuthRoute) {
      originalConfig._retried = true;
      const refreshed = await refreshAccessToken();
      if (refreshed) {
        originalConfig.headers.set('Authorization', `Bearer ${refreshed.accessToken}`);
        return http.request(originalConfig);
      }
    }

    return Promise.reject(toApiError(error));
  },
);
