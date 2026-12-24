'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, messageOf } from './api';
import { useSession } from './session';
import type { Comment, Question, Snapshot } from './types';

/** Adds the latest window of balls to the ones already loaded. */
function merge(previous: Comment[], latest: Comment[]): Comment[] {
  const oldest = latest.at(-1)?.id;
  return oldest === undefined ? [] : [...latest, ...previous.filter((c) => c.id < oldest)];
}

export function useMatch(id: string) {
  const { socket, token, ready, refresh } = useSession();
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [commentary, setCommentary] = useState<Comment[]>([]);
  const [reachedStart, setReachedStart] = useState(false);
  const [questions, setQuestions] = useState<Question[] | null>(null);
  const [watching, setWatching] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [won, setWon] = useState<number | null>(null);
  const seenQuestions = useRef<Question[] | null>(null);

  const apply = useCallback((s: Snapshot) => {
    setSnapshot(s);
    setCommentary((prev) => merge(prev, s.commentary));
    setError(null);
  }, []);

  const loadQuestions = useCallback(async () => {
    const { questions: next } = await api<{ questions: Question[] }>(`/matches/${id}/questions`, { token });
    const before = seenQuestions.current;
    if (before) {
      const points = next
        .filter((q) => q.awarded && before.some((b) => b.id === q.id && b.awarded === null && b.myPick))
        .reduce((sum, q) => sum + q.awarded!, 0);
      if (points) setWon(points);
    }
    seenQuestions.current = next;
    setQuestions(next);
  }, [id, token]);

  useEffect(() => {
    let current = true;
    api<Snapshot>(`/matches/${id}`)
      .then((s) => current && apply(s))
      .catch((err) => current && setError(messageOf(err)));
    return () => {
      current = false;
    };
  }, [id, apply]);

  useEffect(() => {
    if (!ready) return;
    seenQuestions.current = null;
    loadQuestions().catch(() => {});
  }, [ready, loadQuestions]);

  useEffect(() => {
    if (!socket) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const join = () => {
      socket.emit('match:join', id);
      loadQuestions().catch(() => {});
    };
    const onUpdate = ({ snapshot: s }: { snapshot: Snapshot }) => {
      if (s.match.id === id) apply(s);
    };
    // Votes come in bursts; one refetch covers all of them.
    const onQuestions = ({ settled }: { settled: boolean }) => {
      if (settled) refresh();
      timer ??= setTimeout(() => {
        timer = undefined;
        loadQuestions().catch(() => {});
      }, 300 + Math.random() * 700);
    };
    const onPresence = (p: { watching: number }) => setWatching(p.watching);

    if (socket.connected) join();
    socket.on('connect', join);
    socket.on('match:update', onUpdate);
    socket.on('questions:changed', onQuestions);
    socket.on('presence', onPresence);
    return () => {
      clearTimeout(timer);
      socket.emit('match:leave');
      socket.off('connect', join);
      socket.off('match:update', onUpdate);
      socket.off('questions:changed', onQuestions);
      socket.off('presence', onPresence);
    };
  }, [socket, id, apply, loadQuestions, refresh]);

  useEffect(() => {
    if (won === null) return;
    const t = setTimeout(() => setWon(null), 5000);
    return () => clearTimeout(t);
  }, [won]);

  const loadOlder = useCallback(async () => {
    const oldest = commentary.at(-1)?.id;
    if (!oldest) return;
    const { commentary: older } = await api<{ commentary: Comment[] }>(
      `/matches/${id}/commentary?before=${oldest}&limit=60`,
    );
    if (older.length < 60) setReachedStart(true);
    setCommentary((prev) => [...prev, ...older.filter((o) => o.id < (prev.at(-1)?.id ?? Infinity))]);
  }, [id, commentary]);

  return {
    snapshot, commentary, questions, watching, error, won,
    loadOlder, loadQuestions,
    hasOlder: !reachedStart && commentary.length >= 30,
  };
}
