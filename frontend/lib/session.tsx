'use client';

import {
  createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode,
} from 'react';
import { io, type Socket } from 'socket.io-client';
import { api, API_URL, ApiError } from './api';
import type { User } from './types';

interface Session {
  user: User | null;
  token: string | null;
  /** False until a saved login has been checked. */
  ready: boolean;
  socket: Socket | null;
  connected: boolean;
  signIn: (mode: 'login' | 'register', username: string, password: string) => Promise<void>;
  signOut: () => void;
  refresh: () => Promise<void>;
}

const Context = createContext<Session | null>(null);
const KEY = 'krikbuzz.token';

const storage = {
  get: () => {
    try {
      return localStorage.getItem(KEY);
    } catch {
      return null;
    }
  },
  set: (token: string | null) => {
    try {
      if (token) localStorage.setItem(KEY, token);
      else localStorage.removeItem(KEY);
    } catch {
      // Private browsing: the login lasts until the tab closes.
    }
  },
};

export function SessionProvider({ children }: { children: ReactNode }) {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);
  const [socket, setSocket] = useState<Socket | null>(null);
  const [connected, setConnected] = useState(false);

  const signOut = useCallback(() => {
    storage.set(null);
    setToken(null);
    setUser(null);
  }, []);

  useEffect(() => {
    const saved = storage.get();
    if (!saved) return setReady(true);
    api<{ user: User }>('/auth/me', { token: saved })
      .then(({ user }) => {
        setToken(saved);
        setUser(user);
      })
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) storage.set(null);
      })
      .finally(() => setReady(true));
  }, []);

  useEffect(() => {
    if (!ready) return;
    const s = io(API_URL, { auth: { token }, transports: ['websocket', 'polling'] });
    s.on('connect', () => setConnected(true));
    s.on('disconnect', () => setConnected(false));
    setSocket(s);
    return () => {
      s.disconnect();
      setConnected(false);
    };
  }, [ready, token]);

  const signIn = useCallback<Session['signIn']>(async (mode, username, password) => {
    const res = await api<{ token: string; user: User }>(`/auth/${mode}`, {
      method: 'POST',
      body: { username, password },
    });
    storage.set(res.token);
    setToken(res.token);
    setUser(res.user);
  }, []);

  const refresh = useCallback(async () => {
    if (!token) return;
    try {
      setUser((await api<{ user: User }>('/auth/me', { token })).user);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) signOut();
    }
  }, [token, signOut]);

  const value = useMemo(
    () => ({ user, token, ready, socket, connected, signIn, signOut, refresh }),
    [user, token, ready, socket, connected, signIn, signOut, refresh],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useSession() {
  const session = useContext(Context);
  if (!session) throw new Error('useSession needs a SessionProvider');
  return session;
}
