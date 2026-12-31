import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { loginApi, logoutApi, registerApi } from '../../api/auth';
import { refreshAccessToken, setAccessToken, setSessionListener } from '../../api/http';
import type { AuthDto, RegisterInput, UserDto } from '../../types/api';

interface AuthContextValue {
  user: UserDto | null;
  loading: boolean;
  login: (input: { email: string; password: string }) => Promise<AuthDto>;
  register: (input: RegisterInput) => Promise<AuthDto>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserDto | null>(null);
  const [loading, setLoading] = useState(true);
  const queryClient = useQueryClient();

  useEffect(() => {
    setSessionListener((auth) => {
      setUser(auth ? auth.user : null);
    });

    let active = true;
    void refreshAccessToken()
      .then((auth) => {
        if (active) {
          setUser(auth ? auth.user : null);
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });

    return () => {
      active = false;
      setSessionListener(null);
    };
  }, []);

  const login = useCallback(async (input: { email: string; password: string }) => {
    const auth = await loginApi(input);
    setAccessToken(auth.accessToken);
    setUser(auth.user);
    return auth;
  }, []);

  const register = useCallback(async (input: RegisterInput) => {
    const auth = await registerApi(input);
    setAccessToken(auth.accessToken);
    setUser(auth.user);
    return auth;
  }, []);

  const logout = useCallback(async () => {
    await logoutApi();
    setUser(null);
    queryClient.clear();
  }, [queryClient]);

  const value = useMemo<AuthContextValue>(
    () => ({ user, loading, login, register, logout }),
    [user, loading, login, register, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
