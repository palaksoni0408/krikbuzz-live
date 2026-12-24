'use client';

import { useCallback, useEffect, useState } from 'react';
import { Loading, Problem } from '@/components/Loading';
import { MatchCard } from '@/components/MatchCard';
import { api, messageOf } from '@/lib/api';
import { useSession } from '@/lib/session';
import type { Match } from '@/lib/types';

const SECTIONS = [
  { status: 'live', title: 'On now', empty: 'No match is being played. The next one starts soon.' },
  { status: 'upcoming', title: 'Coming up', empty: null },
  { status: 'completed', title: 'Results', empty: null },
] as const;

export default function Home() {
  const { socket } = useSession();
  const [matches, setMatches] = useState<Match[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    () =>
      api<{ matches: Match[] }>('/matches')
        .then((r) => setMatches(r.matches))
        .catch((err) => setError(messageOf(err))),
    [],
  );
  useEffect(() => void load(), [load]);

  useEffect(() => {
    if (!socket) return;
    const score = (m: Match) => setMatches((prev) => prev?.map((p) => (p.id === m.id ? m : p)) ?? prev);
    socket.on('matches:score', score);
    socket.on('matches:changed', load);
    socket.io.on('reconnect', load);
    return () => {
      socket.off('matches:score', score);
      socket.off('matches:changed', load);
      socket.io.off('reconnect', load);
    };
  }, [socket, load]);

  if (!matches) return error ? <Problem>{error}</Problem> : <Loading what="matches" />;
  return (
    <div className="space-y-8">
      <h1 className="sr-only">Cricket matches</h1>
      {SECTIONS.map(({ status, title, empty }) => {
        const list = matches.filter((m) => m.status === status);
        if (!list.length && !empty) return null;
        return (
          <section key={status}>
            <h2 className="font-score text-2xl font-semibold">{title}</h2>
            {status === 'live' && <div aria-hidden className="seam mb-3 mt-1" />}
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {list.map((m) => <MatchCard key={m.id} match={m} />)}
              {!list.length && <p className="text-muted">{empty}</p>}
            </div>
          </section>
        );
      })}
    </div>
  );
}
