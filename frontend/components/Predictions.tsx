'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { messageOf } from '@/lib/api';
import { useSession } from '@/lib/session';
import type { MatchState, OpenOver, Prediction } from '@/lib/types';
import { LoginPrompt } from './LoginPrompt';

export function Predictions({
  state, predictions, ballAt, reload,
}: {
  state: MatchState;
  predictions: Prediction[] | null;
  ballAt: number;
  reload: () => Promise<void>;
}) {
  const { user, ready } = useSession();
  const open = state.prediction;
  const mine = open && predictions?.find((p) => p.innings === open.innings && p.over === open.over);
  const others = predictions?.filter((p) => p !== mine) ?? [];
  return (
    <div className="space-y-6">
      {ready && !user && <LoginPrompt to="to make a call and earn points." />}
      {open ? (
        <NextOver
          key={`${open.innings}-${open.over}`}
          matchId={state.match.id}
          open={open}
          mine={mine ?? null}
          reload={reload}
          locksAt={state.simulation?.running ? ballAt + (open.ballsToLock + 1) * state.simulation.intervalMs : null}
        />
      ) : (
        <p className="text-muted">
          {state.match.status === 'upcoming' ? 'Predictions open when the match starts.' : 'Predictions for this match are closed.'}
        </p>
      )}
      {others.length > 0 && (
        <section>
          <h2 className="font-semibold">Your calls</h2>
          <ul className="mt-1 divide-y divide-line">
            {others.map((p) => (
              <li key={p.id} className="flex justify-between gap-4 py-2.5 text-[15px]">
                <span>
                  Innings {p.innings}, over {p.over + 1}
                  <span className="block text-sm text-muted">
                    You said {p.bucket}.{' '}
                    {p.status === 'open'
                      ? 'Locked. The result comes when the over ends.'
                      : p.status === 'void'
                        ? 'The innings ended first, so it doesn\'t count.'
                        : `It went for ${p.actualRuns}.`}
                  </span>
                </span>
                {p.status === 'scored' && (
                  <b className={`shrink-0 tabular-nums ${p.points ? 'text-turf' : 'text-muted'}`}>
                    {p.points ? `+${p.points}` : '0'}
                  </b>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <Link
        href={`/leaderboard?match=${state.match.id}`}
        className="inline-flex min-h-11 items-center font-semibold text-cherry underline underline-offset-4"
      >
        See the leaderboard
      </Link>
    </div>
  );
}

function NextOver({
  matchId, open, mine, reload, locksAt,
}: {
  matchId: string;
  open: OpenOver;
  mine: Prediction | null;
  reload: () => Promise<void>;
  locksAt: number | null;
}) {
  const { user, call } = useSession();
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const picked = saving ?? mine?.bucket;

  const choose = async (bucket: string) => {
    setSaving(bucket);
    setError(null);
    try {
      await call(`/matches/${matchId}/predictions`, {
        method: 'POST',
        body: { bucket, innings: open.innings, over: open.over },
      });
    } catch (err) {
      setError(messageOf(err));
    }
    await reload().catch(() => {});
    setSaving(null);
  };

  return (
    <fieldset disabled={!user || !!mine || saving !== null}>
      <legend className="font-semibold">
        How many runs will come in over {open.over + 1}?
        <span className="block font-normal text-muted">{open.team} batting, innings {open.innings}</span>
      </legend>
      <Countdown locksAt={locksAt} ballsToLock={open.ballsToLock} />
      <div className="mt-3 grid grid-cols-3 gap-2">
        {open.buckets.map((bucket) => (
          <button
            key={bucket}
            type="button"
            onClick={() => choose(bucket)}
            aria-pressed={picked === bucket}
            className={`min-h-16 rounded-md border font-score text-2xl font-semibold ${
              picked === bucket
                ? 'border-cherry bg-cherry text-white'
                : 'border-line enabled:hover:border-ink disabled:text-muted'
            }`}
          >
            {bucket}
          </button>
        ))}
      </div>
      <p className="mt-2 text-sm text-muted" role={error ? 'alert' : 'status'}>
        {error ??
          (mine
            ? `Your call is in: ${mine.bucket}.`
            : '10 points if you\'re right, 3 for the range next to it. One call per over, and it can\'t be changed.')}
      </p>
    </fieldset>
  );
}

function Countdown({ locksAt, ballsToLock }: { locksAt: number | null; ballsToLock: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);
  const balls = ballsToLock === 0 ? 'before the next ball' : `after ${ballsToLock} more ${ballsToLock === 1 ? 'ball' : 'balls'}`;
  const seconds = locksAt === null ? null : Math.max(0, Math.ceil((locksAt - now) / 1000));
  return (
    <p className="mt-2 flex items-baseline gap-2">
      {seconds !== null && (
        // The seconds would flood a screen reader; the balls say the same.
        <span aria-hidden className="font-score text-3xl font-semibold tabular-nums">0:{String(seconds).padStart(2, '0')}</span>
      )}
      <span className="text-sm text-muted">Locks {balls}</span>
    </p>
  );
}
