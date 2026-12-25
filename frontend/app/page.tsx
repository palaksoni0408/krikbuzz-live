'use client';

import { useCallback, useEffect, useState } from 'react';
import { Loading, Problem } from '@/components/Loading';
import { MatchCard } from '@/components/MatchCard';
import { api, messageOf } from '@/lib/api';
import type { MatchSummary, PastInnings } from '@/lib/types';

const SECTIONS = [
  { status: 'live', title: 'On now', empty: 'No match is being played right now.' },
  { status: 'upcoming', title: 'Coming up', empty: null },
  { status: 'completed', title: 'Results', empty: null },
] as const;

export default function Home() {
  const [matches, setMatches] = useState<MatchSummary[] | null>(null);
  const [past, setPast] = useState<PastInnings[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setMatches((await api<{ matches: MatchSummary[] }>('/matches')).matches);
      setError(null);
    } catch (err) {
      setError(messageOf(err));
    }
  }, []);
  useEffect(() => {
    load();
    const timer = setInterval(() => document.visibilityState === 'visible' && load(), 5000);
    return () => clearInterval(timer);
  }, [load]);

  const demo = matches?.find((m) => m.continuous);
  const demoId = demo?.id;
  const game = demo?.game;
  useEffect(() => {
    if (!demoId) return;
    api<{ innings: PastInnings[] }>(`/matches/${demoId}/innings`)
      .then((r) => setPast(r.innings))
      .catch(() => {});
  }, [demoId, game]);

  if (!matches) return error ? <Problem retry={load}>{error}</Problem> : <Loading what="matches" />;
  const results = past.filter((i) => i.result).slice(0, 5);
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
      {results.length > 0 && (
        <section>
          <h2 className="font-score text-2xl font-semibold">Earlier demo games</h2>
          <ul className="mt-3 divide-y divide-line rounded-lg border border-line bg-white px-4">
            {results.map((chase) => {
              const first = past.find((i) => i.number === chase.number - 1);
              return (
                <li key={chase.number} className="py-3">
                  <p className="font-medium">{chase.result}</p>
                  <p className="text-sm tabular-nums text-muted">
                    {first && `${first.battingTeam} ${first.runs}/${first.wickets} (${first.overs}), `}
                    {chase.battingTeam} {chase.runs}/{chase.wickets} ({chase.overs})
                  </p>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
