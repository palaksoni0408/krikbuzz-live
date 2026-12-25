'use client';

import { useState } from 'react';
import type { Ball } from '@/lib/types';

export function Commentary({
  items, hasOlder, loadOlder,
}: {
  items: Ball[];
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
        {items.map((c, i) => {
          const big = c.wicket || c.runsOffBat === 4 || c.runsOffBat === 6;
          return (
          <li key={c.seq}>
            {i > 0 && items[i - 1].innings !== c.innings && (
              <p className="border-b border-line py-3 font-semibold">End of innings {c.innings}</p>
            )}
            <div className="flex gap-3 py-3">
              <div className="w-11 shrink-0 text-center">
                <span
                  className={`block rounded-md py-0.5 font-score text-xl font-semibold ${
                    c.wicket ? 'bg-cherry text-white' : big ? 'bg-willow' : 'bg-paper'
                  }`}
                >
                  {c.symbol}
                </span>
                <span className="text-sm tabular-nums text-muted">{c.over}.{c.ball}</span>
              </div>
              <p className={`leading-relaxed ${big ? 'font-semibold' : ''}`}>{c.commentary}</p>
            </div>
          </li>
          );
        })}
      </ol>
      {hasOlder && (
        <button onClick={more} disabled={state === 'loading'} className="btn-quiet mt-3 w-full">
          {state === 'loading' ? 'Loading…' : state === 'failed' ? 'That failed. Try again' : 'Show earlier balls'}
        </button>
      )}
    </>
  );
}
