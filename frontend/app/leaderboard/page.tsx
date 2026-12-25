'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { Loading, Problem } from '@/components/Loading';
import { api, messageOf } from '@/lib/api';
import { useSession } from '@/lib/session';
import { follow, FROM_NOW } from '@/lib/socket';
import type { Entry } from '@/lib/types';

export default function LeaderboardPage() {
  return (
    <Suspense fallback={<Loading what="the leaderboard" />}>
      <Leaderboard />
    </Suspense>
  );
}

function Leaderboard() {
  const matchId = useSearchParams().get('match') ?? 'demo';
  const { user } = useSession();
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<{ leaderboard: Entry[] }>(`/matches/${encodeURIComponent(matchId)}/leaderboard`);
      setEntries(r.leaderboard);
      setError(null);
    } catch (err) {
      setError(messageOf(err));
    }
  }, [matchId]);

  useEffect(() => {
    load();
    return follow(matchId, {
      since: () => FROM_NOW,
      onEvent: (e) => {
        // Points only change when an over ends.
        if (e.type === 'over_result' || e.type === 'ready') setTimeout(load, Math.random() * 500);
      },
    });
  }, [matchId, load]);

  if (!entries) return error ? <Problem retry={load}>{error}</Problem> : <Loading what="the leaderboard" />;
  return (
    <div className="mx-auto max-w-2xl">
      <h1 className="font-score text-3xl font-semibold">Leaderboard</h1>
      <p className="mt-1 text-muted">
        10 points for calling an over's runs right, 3 for the range next to it. It updates after every over.
      </p>
      <Link href={`/match/${matchId}`} className="inline-flex min-h-11 items-center font-semibold text-cherry underline underline-offset-4">
        Go to the match
      </Link>
      {error && <p role="alert" className="text-sm text-cherry">{error} Showing the last known table.</p>}
      {entries.length === 0 ? (
        <p className="mt-4 rounded-lg border border-line bg-white p-6 text-center">
          Nobody is on the board yet. Open the match and call the next over.
        </p>
      ) : (
        <table className="mt-2 w-full rounded-lg bg-white text-left">
          <thead>
            <tr className="border-b border-line text-sm text-muted">
              <th className="w-14 px-4 py-2 font-medium">Rank</th>
              <th className="py-2 font-medium">Fan</th>
              <th className="py-2 text-right font-medium">Correct</th>
              <th className="px-4 py-2 text-right font-medium">Points</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => {
              const me = e.userId === user?.id;
              return (
                <tr key={e.userId} className={`border-b border-line/70 ${me ? 'bg-willow/20 font-semibold' : ''}`}>
                  <td className="px-4 py-3 font-score text-xl tabular-nums">{e.rank}</td>
                  <td className="py-3 break-words">{e.name}{me && ' (you)'}</td>
                  <td className="py-3 text-right tabular-nums">{e.correctPredictions} of {e.predictions}</td>
                  <td className="px-4 py-3 text-right font-score text-xl font-semibold tabular-nums">{e.totalPoints}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
