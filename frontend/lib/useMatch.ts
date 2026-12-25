'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, messageOf } from './api';
import { useSession } from './session';
import { follow } from './socket';
import type { Ball, ChatMessage, LiveEvent, MatchState, Prediction } from './types';

const PAGE = 30;
/** The demo never ends, so the list on screen has to stop somewhere. */
const MAX_BALLS = 600;

const saved = {
  key: (id: string) => `krikbuzz.match.${id}`,
  read(id: string): { state: MatchState; balls: Ball[] } | null {
    try {
      return JSON.parse(localStorage.getItem(this.key(id)) ?? 'null');
    } catch {
      return null;
    }
  },
  write(id: string, state: MatchState, balls: Ball[]) {
    try {
      localStorage.setItem(this.key(id), JSON.stringify({ state, balls: balls.slice(0, PAGE) }));
    } catch {
      // No room or no permission: the match just won't open offline.
    }
  },
};

export function useMatch(id: string) {
  const { user, call } = useSession();
  const [state, setState] = useState<MatchState | null>(null);
  const [balls, setBalls] = useState<Ball[]>([]);
  const [chat, setChat] = useState<ChatMessage[] | null>(null);
  const [predictions, setPredictions] = useState<Prediction[] | null>(null);
  const [connected, setConnected] = useState(false);
  const [stale, setStale] = useState(false);
  const [watching, setWatching] = useState<number | null>(null);
  const [reachedStart, setReachedStart] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [won, setWon] = useState<number | null>(null);
  /** When the newest ball arrived, for the prediction countdown. */
  const [ballAt, setBallAt] = useState(() => Date.now());
  const [attempt, setAttempt] = useState(0);
  const lastSeq = useRef(0);
  const known = useRef<Prediction[] | null>(null);
  const userId = user?.id;

  const loadPredictions = useCallback(async () => {
    if (!userId) {
      known.current = null;
      return setPredictions(null);
    }
    const { predictions: next } = await call<{ predictions: Prediction[] }>(`/matches/${id}/predictions/me`);
    const waiting = new Set(known.current?.filter((p) => p.status === 'open').map((p) => p.id));
    const points = next.filter((p) => waiting.has(p.id)).reduce((sum, p) => sum + (p.points ?? 0), 0);
    if (points) setWon(points);
    known.current = next;
    setPredictions(next);
  }, [id, userId, call]);
  const reloadPredictions = useRef(loadPredictions);
  useEffect(() => {
    reloadPredictions.current = loadPredictions;
    loadPredictions().catch(() => {});
  }, [loadPredictions]);

  const loadChat = useCallback(
    () => api<{ messages: ChatMessage[] }>(`/matches/${id}/chat`).then((r) => setChat(r.messages)),
    [id],
  );

  useEffect(() => {
    let stop: (() => void) | undefined;
    let left = false;

    const onEvent = (event: LiveEvent) => {
      switch (event.type) {
        case 'ball': {
          // The server never repeats a ball; this holds even if it did.
          if (event.seq <= lastSeq.current) return;
          lastSeq.current = event.seq;
          setBalls((prev) => [event, ...prev].slice(0, MAX_BALLS));
          setBallAt(Date.now());
          return;
        }
        case 'state':
          setStale(false);
          return setState((prev) =>
            prev && event.state.match.lastSeq < prev.match.lastSeq ? prev : event.state,
          );
        case 'ready':
          // Chat and results have no sequence, so they are read again.
          loadChat().catch(() => {});
          reloadPredictions.current().catch(() => {});
          return;
        case 'undo':
          return setBalls((prev) => prev.filter((b) => b.seq !== event.seq));
        case 'commentary': {
          const texts = new Map(event.items.map((i) => [i.seq, i.text]));
          return setBalls((prev) =>
            prev.map((b) => (texts.has(b.seq) ? { ...b, commentary: texts.get(b.seq)!, aiCommentary: true } : b)),
          );
        }
        case 'summary':
          return setState((prev) =>
            prev && {
              ...prev,
              innings: prev.innings.map((i) => (i.number === event.innings ? { ...i, summary: event } : i)),
            },
          );
        case 'over_result':
          // A crowd finishes the over together, so the reads are spread out.
          setTimeout(() => reloadPredictions.current().catch(() => {}), Math.random() * 1000);
          return;
        case 'chat':
          return setChat((prev) =>
            prev?.some((m) => m.id === event.message.id) ? prev : [...(prev ?? []), event.message].slice(-200),
          );
        case 'chat_deleted':
          return setChat((prev) => prev?.filter((m) => m.id !== event.id) ?? prev);
        case 'presence':
          return setWatching(event.watching);
      }
    };

    const show = (s: MatchState, b: Ball[]) => {
      setState(s);
      setBalls(b);
      setReachedStart(b.length < PAGE);
      lastSeq.current = b[0]?.seq ?? 0;
    };
    const load = async () => {
      setError(null);
      if (!navigator.onLine) {
        const copy = saved.read(id);
        if (copy) {
          show(copy.state, copy.balls);
          setStale(true);
        }
      }
      const [s, { commentary }] = await Promise.all([
        api<MatchState>(`/matches/${id}`),
        api<{ commentary: Ball[] }>(`/matches/${id}/commentary?limit=${PAGE}`),
      ]);
      if (left) return;
      show(s, commentary);
      setStale(false);
      stop = follow(id, { since: () => lastSeq.current, onEvent, onStatus: setConnected });
    };
    load().catch((err) => {
      if (left) return;
      const copy = saved.read(id);
      if (copy) {
        show(copy.state, copy.balls);
        setStale(true);
      }
      setError(messageOf(err));
    });
    // Opened offline: start for real as soon as there is a connection.
    const online = () => !stop && setAttempt((n) => n + 1);
    window.addEventListener('online', online);
    return () => {
      left = true;
      stop?.();
      window.removeEventListener('online', online);
    };
  }, [id, attempt, loadChat]);

  // A copy for opening the match without a connection.
  useEffect(() => {
    if (state && !stale) saved.write(id, state, balls);
  }, [id, state, balls, stale]);

  useEffect(() => {
    if (won === null) return;
    const t = setTimeout(() => setWon(null), 5000);
    return () => clearTimeout(t);
  }, [won]);

  const loadOlder = useCallback(async () => {
    const oldest = balls.at(-1)?.seq;
    if (!oldest) return;
    const { commentary } = await api<{ commentary: Ball[] }>(
      `/matches/${id}/commentary?before=${oldest}&limit=60`,
    );
    if (commentary.length < 60) setReachedStart(true);
    setBalls((prev) => [...prev, ...commentary.filter((b) => b.seq < (prev.at(-1)?.seq ?? Infinity))]);
  }, [id, balls]);

  return {
    state, balls, chat, predictions, connected, stale, watching, error, won, ballAt,
    loadOlder, loadChat, loadPredictions,
    retry: () => setAttempt((n) => n + 1),
    hasOlder: !reachedStart && balls.length < MAX_BALLS,
  };
}
