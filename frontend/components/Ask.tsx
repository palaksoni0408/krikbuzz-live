'use client';

import { useState } from 'react';
import { api, messageOf } from '@/lib/api';
import { useSession } from '@/lib/session';
import { LoginPrompt } from './LoginPrompt';

const IDEAS = ['Who is ahead right now?', 'Who is the top scorer?', 'Which bowler has the best figures?', 'How did the last wicket fall?'];

interface Exchange {
  id: number;
  question: string;
  answer?: string;
  source?: 'gemini' | 'scorecard';
  error?: string;
}

export function Ask({ matchId }: { matchId: string }) {
  const { user, token, ready } = useSession();
  const [log, setLog] = useState<Exchange[]>([]);
  const [draft, setDraft] = useState('');
  const busy = log.some((x) => !x.answer && !x.error);

  const ask = async (question: string) => {
    if (busy || question.trim().length < 2) return;
    const id = Date.now();
    setLog((l) => [{ id, question }, ...l]);
    setDraft('');
    const result: Partial<Exchange> = await api<{ answer: string; source: 'gemini' | 'scorecard' }>(
      `/matches/${matchId}/ask`,
      { method: 'POST', token, body: { question } },
    ).catch((err) => ({ error: messageOf(err) }));
    setLog((l) => l.map((x) => (x.id === id ? { ...x, ...result } : x)));
  };

  return (
    <div>
      <p className="text-muted">Ask about this match. Answers come from the live scorecard and commentary.</p>
      {user ? (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              ask(draft);
            }}
            className="mt-3 flex gap-2"
          >
            <label className="sr-only" htmlFor="ask">Your question</label>
            <input
              id="ask" className="field" maxLength={300} value={draft} autoComplete="off"
              onChange={(e) => setDraft(e.target.value)} placeholder="What do you want to know?"
            />
            <button className="btn" disabled={busy || draft.trim().length < 2}>Ask</button>
          </form>
          <div className="mt-3 flex flex-wrap gap-2">
            {IDEAS.map((q) => (
              <button key={q} onClick={() => ask(q)} disabled={busy} className="btn-quiet px-3 text-sm font-medium">
                {q}
              </button>
            ))}
          </div>
        </>
      ) : (
        ready && <div className="mt-3"><LoginPrompt to="to ask a question." /></div>
      )}
      <ol aria-live="polite" className="mt-5 space-y-5">
        {log.map((x) => (
          <li key={x.id}>
            <p className="font-semibold">{x.question}</p>
            {x.error ? (
              <p className="mt-1 text-cherry">{x.error}</p>
            ) : x.answer ? (
              <>
                <p className="mt-1 leading-relaxed">{x.answer}</p>
                <p className="mt-1 text-sm text-muted">
                  {x.source === 'gemini' ? 'Answered by Gemini. It can make mistakes.' : 'Answered from the scorecard, without AI.'}
                </p>
              </>
            ) : (
              <p className="mt-1 text-muted">Checking the scorecard…</p>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
