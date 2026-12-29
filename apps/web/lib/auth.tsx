'use client';

import * as React from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { mutate as globalMutate } from 'swr';
import type { Socket } from 'socket.io-client';
import { hasPermission, type Permission } from '@lead/shared';
import {
  api,
  ApiError,
  getAccessToken,
  login as apiLogin,
  logout as apiLogout,
  onTokenChange,
  refreshAccessToken,
  setAccessToken,
  setAuthFailureHandler,
  setErrorCodeHandler,
} from './api';
import { connectSocket, disconnectSocket } from './socket';
import type { MeResponse } from './types';
import { useToast } from '@/components/ui/toast';

type Status = 'loading' | 'authenticated' | 'unauthenticated';

interface AuthContextValue {
  status: Status;
  me: MeResponse | null;
  token: string | null;
  socket: Socket | null;
  publicApiUrl: string;
  login: (input: { email: string; password: string; mfaCode?: string }) => Promise<{ mfaSetupRequired?: boolean }>;
  logout: () => Promise<void>;
  reloadMe: () => Promise<MeResponse | null>;
  switchTenant: (tenantId: string) => Promise<void>;
  /** Grava um novo access token (ex.: após ativar MFA ou trocar senha). */
  applyToken: (token: string) => Promise<void>;
  can: (permission: Permission) => boolean;
}

const AuthContext = React.createContext<AuthContextValue | null>(null);

/** Limpa todo o cache do SWR (troca de empresa / logout). */
function clearSwrCache(revalidate: boolean) {
  return globalMutate(() => true, undefined, { revalidate });
}

export function AuthProvider({ children, publicApiUrl }: { children: React.ReactNode; publicApiUrl: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const toast = useToast();
  const [status, setStatus] = React.useState<Status>('loading');
  const [me, setMe] = React.useState<MeResponse | null>(null);
  const [token, setToken] = React.useState<string | null>(() => getAccessToken());
  const [socket, setSocket] = React.useState<Socket | null>(null);
  const pathRef = React.useRef(pathname);
  pathRef.current = pathname;

  React.useEffect(() => onTokenChange(setToken), []);

  const reloadMe = React.useCallback(async () => {
    try {
      const m = await api.get<MeResponse>('/auth/me');
      setMe(m);
      setStatus('authenticated');
      return m;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setMe(null);
        setStatus('unauthenticated');
      }
      return null;
    }
  }, []);

  // Boot: restaura a sessão a partir do cookie httpOnly de refresh.
  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      const t = getAccessToken() || (await refreshAccessToken());
      if (cancelled) return;
      if (!t) {
        setStatus('unauthenticated');
        return;
      }
      const m = await reloadMe();
      if (!cancelled && !m) setStatus('unauthenticated');
    })();
    return () => {
      cancelled = true;
    };
  }, [reloadMe]);

  // Falha definitiva de sessão => login.
  React.useEffect(() => {
    setAuthFailureHandler(() => {
      setAccessToken(null);
      setMe(null);
      setStatus('unauthenticated');
      disconnectSocket();
      setSocket(null);
      const p = pathRef.current || '/';
      if (!p.startsWith('/login')) router.replace(`/login?next=${encodeURIComponent(p)}`);
    });
    return () => setAuthFailureHandler(null);
  }, [router]);

  // Códigos de erro especiais.
  React.useEffect(() => {
    setErrorCodeHandler((err) => {
      if (err.code === 'MFA_REQUIRED') {
        toast.error('MFA obrigatório', 'Configure a autenticação em dois fatores para continuar.');
        router.push('/configuracoes?tab=perfil&mfa=setup');
      } else if (err.code === 'TENANT_SUSPENDED') {
        toast.error('Empresa suspensa', 'Esta empresa está suspensa. Fale com o suporte.');
      }
    });
    return () => setErrorCodeHandler(null);
  }, [router, toast]);

  // Tempo real: conecta somente com empresa ativa (o gateway exige tenant no token).
  const activeTenantId = me?.activeTenant?.id ?? null;
  React.useEffect(() => {
    if (!token || !activeTenantId || !publicApiUrl) {
      disconnectSocket();
      setSocket(null);
      return;
    }
    setSocket(connectSocket(publicApiUrl, token));
  }, [token, activeTenantId, publicApiUrl]);

  React.useEffect(() => () => disconnectSocket(), []);

  const login = React.useCallback<AuthContextValue['login']>(
    async (input) => {
      const r = await apiLogin(input);
      await clearSwrCache(false);
      await reloadMe();
      return { mfaSetupRequired: r.mfaSetupRequired };
    },
    [reloadMe],
  );

  const logout = React.useCallback(async () => {
    await apiLogout();
    disconnectSocket();
    setSocket(null);
    setMe(null);
    setStatus('unauthenticated');
    await clearSwrCache(false);
    router.replace('/login');
  }, [router]);

  const switchTenant = React.useCallback(
    async (tenantId: string) => {
      const r = await api.post<{ accessToken: string }>('/auth/switch-tenant', { tenantId });
      setAccessToken(r.accessToken);
      await reloadMe();
      await clearSwrCache(true);
    },
    [reloadMe],
  );

  const applyToken = React.useCallback(
    async (t: string) => {
      setAccessToken(t);
      await reloadMe();
    },
    [reloadMe],
  );

  const can = React.useCallback((p: Permission) => hasPermission(me?.role ?? null, p), [me?.role]);

  const value = React.useMemo<AuthContextValue>(
    () => ({ status, me, token, socket, publicApiUrl, login, logout, reloadMe, switchTenant, applyToken, can }),
    [status, me, token, socket, publicApiUrl, login, logout, reloadMe, switchTenant, applyToken, can],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = React.useContext(AuthContext);
  if (!ctx) throw new Error('useAuth precisa do AuthProvider');
  return ctx;
}

/** Inscreve-se em um evento Socket.IO enquanto o componente estiver montado. */
export function useRealtime<T = any>(event: string, handler: (payload: T) => void) {
  const { socket } = useAuth();
  const ref = React.useRef(handler);
  ref.current = handler;
  React.useEffect(() => {
    if (!socket) return;
    const fn = (payload: T) => ref.current(payload);
    socket.on(event, fn);
    return () => {
      socket.off(event, fn);
    };
  }, [socket, event]);
}
