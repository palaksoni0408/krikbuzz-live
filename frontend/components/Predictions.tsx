'use client';

import Link from 'next/link';
import { useState } from 'react';
import { api, messageOf } from '@/lib/api';
import { useSession } from '@/lib/session';
import type { Question } from '@/lib/types';
import { LoginPrompt } from './LoginPrompt';

export function Predictions({
  matchId, questions, reload,
}: {
  matchId: string;
  questions: Question[] | null;
  reload: () => Promise<void>;
}) {
  const { user, ready } = useSession();
  if (!questions) return <p role="status" className="py-10 text-center text-muted">Loading predictions…</p>;
  if (!questions.length) {
    return <p className="py-10 text-center text-muted">Predictions open when the match starts.</p>;
  }
  const active = questions.filter((q) => q.status === 'open' || q.status === 'locked');
  const mine = questions.filter((q) => (q.status === 'settled' || q.status === 'void') && q.myPick);
  return (
    <div className="space-y-6">
      {ready && !user && <LoginPrompt to="to make a call and earn points." />}
      {active.map((q) => (
        <Card key={q.id} question={q} reload={reload} />
      ))}
      {!active.length && <p className="text-muted">Predictions for this match are closed.</p>}
      {mine.length > 0 && (
        <section>
          <h2 className="font-semibold">Your settled calls</h2>
          <ul className="mt-1 divide-y divide-line">
            {mine.map((q) => {
              const label = (key: string | null) => q.options.find((o) => o.key === key)?.label;
              return (
                <li key={q.id} className="flex justify-between gap-4 py-2.5 text-[15px]">
                  <span>
                    {q.prompt}
                    <span className="block text-sm text-muted">
                      You said {label(q.myPick)}.{' '}
                      {q.status === 'void' ? 'This one was called off.' : `It was ${label(q.correctOption)}.`}
                    </span>
                  </span>
                  <b className={`shrink-0 tabular-nums ${q.awarded ? 'text-turf' : 'text-muted'}`}>
                    {q.awarded ? `+${q.awarded}` : '0'}
                  </b>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <Link href={`/leaderboard?match=${matchId}`} className="inline-flex min-h-11 items-center font-semibold text-cherry underline underline-offset-4">
        See this match's leaderboard
      </Link>
    </div>
  );
}

function Card({ question: q, reload }: { question: Question; reload: () => Promise<void> }) {
  const { user, token } = useSession();
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const total = Object.values(q.votes).reduce((a, b) => a + b, 0);
  const picked = saving ?? q.myPick;

  const choose = async (option: string) => {
    setSaving(option);
    setError(null);
    try {
      await api(`/questions/${q.id}/predict`, { method: 'POST', token, body: { option } });
    } catch (err) {
      setError(messageOf(err));
    }
    await reload().catch(() => {});
    setSaving(null);
  };

  return (
    <fieldset disabled={q.status !== 'open' || !user || saving !== null}>
      <legend className="flex w-full justify-between gap-4 font-semibold">
        {q.prompt}
        <span className="shrink-0 text-sm font-medium text-muted">{q.points} pts</span>
      </legend>
      <div className="mt-2 grid grid-cols-2 gap-2">
        {q.options.map((o) => {
          const share = total ? Math.round(((q.votes[o.key] ?? 0) / total) * 100) : 0;
          const on = picked === o.key;
          return (
            <button
              key={o.key}
              onClick={() => choose(o.key)}
              aria-pressed={on}
              className={`relative min-h-12 overflow-hidden rounded-md border px-3 py-2 text-left text-[15px] font-medium ${
                on ? 'border-cherry ring-1 ring-cherry' : 'border-line enabled:hover:border-ink'
              }`}
            >
              <span aria-hidden className="absolute inset-y-0 left-0 bg-willow/25 transition-[width]" style={{ width: `${share}%` }} />
              <span className="relative flex items-center justify-between gap-2">
                {o.label}
                {total > 0 && <span className="text-sm tabular-nums text-muted">{share}%</span>}
              </span>
            </button>
          );
        })}
      </div>
      <p className="mt-1.5 text-sm text-muted" role={error ? 'alert' : undefined}>
        {error ??
          (q.status === 'locked'
            ? 'Closed. Waiting for the answer.'
            : `${total} ${total === 1 ? 'call' : 'calls'} so far.${q.myPick ? ' You can change yours until it closes.' : ''}`)}
      </p>
    </fieldset>
  );
}
