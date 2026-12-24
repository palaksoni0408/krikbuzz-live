'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { Loading, Problem } from '@/components/Loading';
import { api, messageOf } from '@/lib/api';
import { useSession } from '@/lib/session';
import type { Entry } from '@/lib/types';

export default function LeaderboardPage() {
  return (
    <Suspense fallback={<Loading what="the leaderboard" />}>
      <Leaderboard />
    </Suspense>
  );
}

function Leaderboard() {
  const matchId = useSearchParams().get('match');
  const { token, ready } = useSession();
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!ready) return;
    let current = true;
    const load = () =>
      api<{ entries: Entry[] }>(`/leaderboard${matchId ? `?matchId=${encodeURIComponent(matchId)}` : ''}`, { token })
        .then((r) => {
          if (!current) return;
          setEntries(r.entries);
          setError(null);
        })
        .catch((err) => current && setError(messageOf(err)));
    load();
    const timer = setInterval(load, 20_000);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [matchId, token, ready]);

  if (!entries) return error ? <Problem>{error}</Problem> : <Loading what="the leaderboard" />;
  return (
    <div className="mx-auto max-w-2xl">
      <h1 className="font-score text-3xl font-semibold">{matchId ? 'Match leaderboard' : 'Leaderboard'}</h1>
      <p className="mt-1 text-muted">
        10 points for the runs in an over, 30 for the innings total, 50 for the winner.
      </p>
      {matchId && (
        <p className="mt-2 flex gap-5 font-semibold text-cherry underline underline-offset-4">
          <Link href={`/match/${matchId}`} className="flex min-h-11 items-center">Back to the match</Link>
          <Link href="/leaderboard" className="flex min-h-11 items-center">All matches</Link>
        </p>
      )}
      {entries.length === 0 ? (
        <p className="mt-8 rounded-lg border border-line bg-white p-6 text-center">
          Nobody is on the board yet. Open a live match and make the first call.
        </p>
      ) : (
        <table className="mt-4 w-full rounded-lg bg-white text-left">
          <thead>
            <tr className="border-b border-line text-sm text-muted">
              <th className="w-14 px-4 py-2 font-medium">Rank</th>
              <th className="py-2 font-medium">Fan</th>
              <th className="py-2 text-right font-medium">Right calls</th>
              <th className="px-4 py-2 text-right font-medium">Points</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => (
              <tr key={e.username} className={`border-b border-line/70 ${e.isMe ? 'bg-willow/20 font-semibold' : ''}`}>
                <td className="px-4 py-3 font-score text-xl tabular-nums">{e.rank}</td>
                <td className="py-3">{e.username}{e.isMe && ' (you)'}</td>
                <td className="py-3 text-right tabular-nums">{e.correct} of {e.settled}</td>
                <td className="px-4 py-3 text-right font-score text-xl font-semibold tabular-nums">{e.points}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
