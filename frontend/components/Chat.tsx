'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, messageOf } from '@/lib/api';
import { useSession } from '@/lib/session';
import type { ChatMessage } from '@/lib/types';
import { LoginPrompt } from './LoginPrompt';

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

export function Chat({
  matchId, messages, watching, reload,
}: {
  matchId: string;
  messages: ChatMessage[] | null;
  watching: number | null;
  reload: () => Promise<void>;
}) {
  const { user, ready, call } = useSession();
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<{ text: string; blocked: boolean } | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const pinned = useRef(true);

  // Follow new messages unless the reader has scrolled up.
  useEffect(() => {
    if (pinned.current) list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [messages]);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    setError(null);
    try {
      await call(`/matches/${matchId}/chat`, { method: 'POST', body: { text } });
      setDraft('');
      pinned.current = true;
      // The live line brings it too, unless that is reconnecting right now.
      await reload().catch(() => {});
    } catch (err) {
      setError({ text: messageOf(err), blocked: err instanceof ApiError && err.status === 422 });
    }
    setSending(false);
  };

  const remove = (id: number) =>
    call(`/admin/chat/${id}`, { method: 'DELETE' }).catch((err) =>
      setError({ text: messageOf(err), blocked: false }),
    );

  return (
    <div className="flex h-[60dvh] min-h-80 flex-col">
      <p className="flex justify-between pb-2 text-sm text-muted">
        <span>Match chat</span>
        {watching !== null && <span>{watching} watching</span>}
      </p>
      <ol
        ref={list}
        tabIndex={0}
        aria-label="Chat messages"
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        }}
        className="flex-1 space-y-2.5 overflow-y-auto border-y border-line py-3"
      >
        {messages === null && <li className="skeleton h-10"><span className="sr-only">Loading chat…</span></li>}
        {messages?.length === 0 && <li className="text-muted">No messages yet. Say hello.</li>}
        {messages?.map((m) => (
          <li key={m.id} className="flex gap-2 text-[15px] leading-snug">
            <span className="min-w-0 flex-1 break-words">
              <b className={m.userId === user?.id ? 'text-cherry' : ''}>{m.name}</b>
              {m.isAdmin && <span className="ml-1 text-sm text-muted">(admin)</span>}{' '}
              <time dateTime={m.timestamp} className="text-xs text-muted">{time(m.timestamp)}</time>
              <span className="block">{m.text}</span>
            </span>
            {user?.role === 'admin' && (
              <button onClick={() => remove(m.id)} className="min-h-11 shrink-0 text-sm text-muted underline">
                Delete
              </button>
            )}
          </li>
        ))}
      </ol>
      <div className="pt-3">
        {user ? (
          <form onSubmit={send} className="flex gap-2">
            <label className="sr-only" htmlFor="chat">Message</label>
            <input
              id="chat" className="field" maxLength={280} value={draft} autoComplete="off"
              onChange={(e) => setDraft(e.target.value)} placeholder="Say something about the match"
              aria-describedby={error ? 'chat-error' : undefined}
            />
            <button className="btn" disabled={sending || !draft.trim()}>{sending ? 'Checking…' : 'Send'}</button>
          </form>
        ) : (
          ready && <LoginPrompt to="to join the chat." />
        )}
        {error && (
          <p id="chat-error" role="alert" className={`mt-2 text-sm text-cherry ${error.blocked ? 'rounded-md border border-cherry px-3 py-2' : ''}`}>
            {error.text}
            {error.blocked && ' Nobody else saw it. Edit it and send again.'}
          </p>
        )}
      </div>
    </div>
  );
}
