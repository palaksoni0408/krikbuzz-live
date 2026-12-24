'use client';

import { useState } from 'react';
import type { Comment } from '@/lib/types';

export function Commentary({
  items, hasOlder, loadOlder,
}: {
  items: Comment[];
  hasOlder: boolean;
  loadOlder: () => Promise<void>;
}) {
  const [state, setState] = useState<'idle' | 'loading' | 'failed'>('idle');
  if (!items.length) {
    return <p className="py-10 text-center text-muted">Commentary starts with the first ball.</p>;
  }
  const more = async () => {
    setState('loading');
    setState(await loadOlder().then(() => 'idle' as const, () => 'failed' as const));
  };
  return (
    <>
      <ol className="divide-y divide-line">
        {items.map((c, i) => (
          <li key={c.id}>
            {i > 0 && items[i - 1].innings !== c.innings && (
              <p className="border-b border-line py-3 font-semibold">End of the first innings</p>
            )}
            <div className="flex gap-3 py-3">
              <div className="w-11 shrink-0 text-center">
                <span
                  className={`block rounded-md py-0.5 font-score text-xl font-semibold ${
                    c.isWicket ? 'bg-cherry text-white' : c.isBoundary ? 'bg-willow' : 'bg-paper'
                  }`}
                >
                  {c.symbol}
                </span>
                <span className="text-sm tabular-nums text-muted">{c.over}</span>
              </div>
              <p className={`leading-relaxed ${c.isWicket || c.isBoundary ? 'font-semibold' : ''}`}>{c.text}</p>
            </div>
          </li>
        ))}
      </ol>
      {hasOlder && (
        <button onClick={more} disabled={state === 'loading'} className="btn-quiet mt-3 w-full">
          {state === 'loading' ? 'Loading…' : state === 'failed' ? 'That failed. Try again' : 'Show earlier balls'}
        </button>
      )}
    </>
  );
}
