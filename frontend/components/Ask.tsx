'use client';

import { useEffect, useRef, useState } from 'react';
import { messageOf } from '@/lib/api';
import { useSession } from '@/lib/session';
import { LoginPrompt } from './LoginPrompt';

const IDEAS = [
  'Who is ahead right now?', 'Who is the top scorer?', 'What is the run rate?',
  'Who has the best bowling figures?', 'How did the last wicket fall?',
];

interface Exchange {
  id: number;
  question: string;
  answer?: string;
  facts?: object | null;
  model?: string | null;
  error?: string;
}

/** Speech recognition is still prefixed in most browsers, and missing in some. */
interface Recognition {
  lang: string;
  start(): void;
  stop(): void;
  onresult: (e: { results: { [i: number]: { [i: number]: { transcript: string } } } }) => void;
  onerror: (e: { error: string }) => void;
  onend: () => void;
}
const recognition = (): (new () => Recognition) | undefined => {
  const w = window as unknown as Record<string, new () => Recognition>;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};

export function Ask({ matchId }: { matchId: string }) {
  const { user, ready, call } = useSession();
  const [log, setLog] = useState<Exchange[]>([]);
  const [draft, setDraft] = useState('');
  const [canListen, setCanListen] = useState(false);
  const [listening, setListening] = useState<Recognition | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const end = useRef<HTMLLIElement>(null);
  const busy = log.some((x) => !x.answer && !x.error);

  useEffect(() => setCanListen(!!recognition()), []);
  useEffect(() => {
    if (log.length) end.current?.scrollIntoView({ block: 'nearest' });
  }, [log]);

  const ask = async (question: string) => {
    if (busy || question.trim().length < 2) return;
    const id = Date.now();
    setLog((l) => [...l, { id, question }]);
    setDraft('');
    const result: Partial<Exchange> = await call<Partial<Exchange>>(`/matches/${matchId}/ask`, {
      method: 'POST',
      body: { question },
    }).catch((err) => ({ error: messageOf(err) }));
    setLog((l) => l.map((x) => (x.id === id ? { ...x, ...result } : x)));
  };

  const listen = () => {
    if (listening) return listening.stop();
    const r = new (recognition()!)();
    r.lang = 'en-IN';
    r.onresult = (e) => ask(e.results[0][0].transcript);
    r.onerror = (e) =>
      setVoiceError(e.error === 'not-allowed' ? 'Allow the microphone to ask by voice.' : 'I didn\'t catch that. Try again.');
    r.onend = () => setListening(null);
    setVoiceError(null);
    setListening(r);
    r.start();
  };

  return (
    <div>
      <p className="text-muted">Ask about this game. Every answer comes from the stored scores, never a guess.</p>
      <ol aria-live="polite" className="mt-4 space-y-4">
        {log.map((x) => (
          <li key={x.id} className="space-y-2">
            <p className="ml-auto w-fit max-w-[85%] rounded-lg rounded-br-none bg-slab px-3 py-2 text-white">{x.question}</p>
            <div className="w-fit max-w-[90%] rounded-lg rounded-bl-none bg-paper px-3 py-2">
              {x.error ? (
                <p className="text-cherry">
                  {x.error}{' '}
                  <button onClick={() => ask(x.question)} className="min-h-11 font-semibold underline">Ask again</button>
                </p>
              ) : x.answer ? (
                <>
                  <p className="leading-relaxed">{x.answer}</p>
                  {x.facts && (
                    <p className="mt-0.5 text-sm text-muted">
                      {x.model ? 'Worded by AI from the match data.' : 'Straight from the match data.'}
                    </p>
                  )}
                </>
              ) : (
                <p className="text-muted">Checking the match data…</p>
              )}
            </div>
          </li>
        ))}
        <li ref={end} aria-hidden />
      </ol>
      {user ? (
        <>
          <div className="mt-2 flex flex-wrap gap-2">
            {IDEAS.map((q) => (
              <button key={q} onClick={() => ask(q)} disabled={busy} className="btn-quiet px-3 text-sm font-medium">
                {q}
              </button>
            ))}
          </div>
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
            {canListen && (
              <button type="button" onClick={listen} disabled={busy} aria-pressed={!!listening} className="btn-quiet">
                {listening ? 'Listening…' : 'Speak'}
              </button>
            )}
            <button className="btn" disabled={busy || draft.trim().length < 2}>Ask</button>
          </form>
          {voiceError && <p role="alert" className="mt-2 text-sm text-cherry">{voiceError}</p>}
        </>
      ) : (
        ready && <LoginPrompt to="to ask a question." />
      )}
    </div>
  );
}
