import type { CookieOptions, Request, RequestHandler, Response } from 'express';
import { REFRESH_COOKIE_NAME, REFRESH_COOKIE_PATH } from '../config/constants.js';
import type { AppEnv } from '../config/env.js';
import type { AuthService, RequestMeta } from '../services/auth.service.js';
import { AppError } from '../utils/AppError.js';
import { sendSuccess } from '../utils/apiResponse.js';
import type { LoginBody, RegisterBody } from '../validators/auth.validator.js';

function getRequestMeta(req: Request): RequestMeta {
  const userAgent = req.header('user-agent');
  const ip = req.ip;
  return {
    ...(userAgent !== undefined ? { userAgent } : {}),
    ...(ip !== undefined ? { ip } : {}),
  };
}

function getRefreshCookie(req: Request): string | undefined {
  const cookies = req.cookies as Record<string, unknown> | undefined;
  const val = cookies?.[REFRESH_COOKIE_NAME];
  return typeof val === 'string' ? val : undefined;
}

export function createAuthController(authService: AuthService, env: AppEnv) {
  function setRefreshCookie(res: Response, token: string, expiresAt: Date): void {
    const options: CookieOptions = {
      httpOnly: true,
      secure: env.COOKIE_SECURE,
      sameSite: 'strict',
      path: REFRESH_COOKIE_PATH,
      expires: expiresAt,
    };
    res.cookie(REFRESH_COOKIE_NAME, token, options);
  }

  function clearRefreshCookie(res: Response): void {
    const options: CookieOptions = {
      httpOnly: true,
      secure: env.COOKIE_SECURE,
      sameSite: 'strict',
      path: REFRESH_COOKIE_PATH,
    };
    res.clearCookie(REFRESH_COOKIE_NAME, options);
  }

  const register: RequestHandler = async (req, res) => {
    const body = req.validated?.body as RegisterBody;
    const result = await authService.register(body, getRequestMeta(req));
    setRefreshCookie(res, result.refreshToken, result.refreshExpiresAt);
    sendSuccess(res, 201, result.auth, { requestId: req.requestId });
  };

  const login: RequestHandler = async (req, res) => {
    const body = req.validated?.body as LoginBody;
    const result = await authService.login(body, getRequestMeta(req));
    setRefreshCookie(res, result.refreshToken, result.refreshExpiresAt);
    sendSuccess(res, 200, result.auth, { requestId: req.requestId });
  };

  const refresh: RequestHandler = async (req, res) => {
    const rawCookie = getRefreshCookie(req);
    try {
      const result = await authService.refresh(rawCookie, getRequestMeta(req));
      setRefreshCookie(res, result.refreshToken, result.refreshExpiresAt);
      sendSuccess(res, 200, result.auth, { requestId: req.requestId });
    } catch (err) {
      if (err instanceof AppError && err.status === 401) {
        clearRefreshCookie(res);
      }
      throw err;
    }
  };

  const logout: RequestHandler = async (req, res) => {
    const rawCookie = getRefreshCookie(req);
    await authService.logout(rawCookie);
    clearRefreshCookie(res);
    res.status(204).send();
  };

  const me: RequestHandler = async (req, res) => {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.');
    }
    const user = await authService.getMe(req.user.sub);
    sendSuccess(res, 200, user, { requestId: req.requestId });
  };

  return { register, login, refresh, logout, me };
}
