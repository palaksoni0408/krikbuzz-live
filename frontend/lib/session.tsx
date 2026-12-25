'use client';

import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode,
} from 'react';
import { api, ApiError } from './api';
import type { User } from './types';

interface Tokens {
  token: string;
  refreshToken: string;
}
interface Session {
  user: User | null;
  /** False until a saved login has been checked. */
  ready: boolean;
  signIn: (
    mode: 'login' | 'signup',
    details: { name?: string; email: string; password: string },
  ) => Promise<void>;
  signOut: () => void;
  /** Calls the API as this person, renewing the login when it has run out. */
  call: <T>(path: string, options?: { method?: string; body?: unknown }) => Promise<T>;
}

const Context = createContext<Session | null>(null);
const KEY = 'krikbuzz.session';

const storage = {
  get(): Tokens | null {
    try {
      return JSON.parse(localStorage.getItem(KEY) ?? 'null');
    } catch {
      return null;
    }
  },
  set(tokens: Tokens | null) {
    try {
      if (tokens) localStorage.setItem(KEY, JSON.stringify(tokens));
      else localStorage.removeItem(KEY);
    } catch {
      // Private browsing: the login lasts until the tab closes.
    }
  },
};

export function SessionProvider({ children }: { children: ReactNode }) {
  const tokens = useRef<Tokens | null>(null);
  const renewing = useRef<Promise<void> | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);

  const keep = useCallback((next: Tokens | null) => {
    tokens.current = next;
    storage.set(next);
    if (!next) setUser(null);
  }, []);

  const call = useCallback<Session['call']>(
    async (path, options) => {
      const used = tokens.current;
      try {
        return await api(path, { ...options, token: used?.token });
      } catch (err) {
        if (!(err instanceof ApiError) || err.status !== 401 || !used) throw err;
        // Several calls can fail at once; they share one renewal.
        renewing.current ??= api<{ token: string }>('/auth/refresh', {
          method: 'POST',
          body: { refreshToken: used.refreshToken },
        })
          .then(({ token }) => keep({ ...used, token }))
          .catch((failure) => {
            if (failure instanceof ApiError && failure.status === 401) keep(null);
            throw failure;
          })
          .finally(() => (renewing.current = null));
        await renewing.current;
        return api(path, { ...options, token: tokens.current?.token });
      }
    },
    [keep],
  );

  useEffect(() => {
    tokens.current = storage.get();
    if (!tokens.current) return setReady(true);
    call<{ user: User }>('/auth/me')
      .then((r) => setUser(r.user))
      .catch(() => {})
      .finally(() => setReady(true));
  }, [call]);

  const signIn = useCallback<Session['signIn']>(
    async (mode, details) => {
      const { user: who, ...next } = await api<Tokens & { user: User }>(`/auth/${mode}`, {
        method: 'POST',
        body: details,
      });
      keep(next);
      setUser(who);
    },
    [keep],
  );

  const signOut = useCallback(() => {
    const refreshToken = tokens.current?.refreshToken;
    keep(null);
    if (refreshToken) api('/auth/logout', { method: 'POST', body: { refreshToken } }).catch(() => {});
  }, [keep]);

  const value = useMemo(
    () => ({ user, ready, signIn, signOut, call }),
    [user, ready, signIn, signOut, call],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useSession() {
  const session = useContext(Context);
  if (!session) throw new Error('useSession needs a SessionProvider');
  return session;
}
