'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, messageOf } from '@/lib/api';
import { useSession } from '@/lib/session';
import type { ChatMessage } from '@/lib/types';
import { LoginPrompt } from './LoginPrompt';

export function Chat({ matchId, watching }: { matchId: string; watching: number | null }) {
  const { socket, connected, user, token, ready } = useSession();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const pinned = useRef(true);

  // Loaded again after every reconnect, to pick up what was missed.
  useEffect(() => {
    let current = true;
    api<{ messages: ChatMessage[] }>(`/matches/${matchId}/chat`)
      .then((r) => current && setMessages(r.messages))
      .catch((err) => current && setError(messageOf(err)));
    return () => {
      current = false;
    };
  }, [matchId, connected]);

  useEffect(() => {
    if (!socket) return;
    const add = (m: ChatMessage) => {
      if (m.matchId !== matchId) return;
      setMessages((prev) => (prev.some((p) => p.id === m.id) ? prev : [...prev, m].slice(-200)));
    };
    const drop = ({ id }: { id: number }) => setMessages((prev) => prev.filter((m) => m.id !== id));
    socket.on('chat:new', add);
    socket.on('chat:deleted', drop);
    return () => {
      socket.off('chat:new', add);
      socket.off('chat:deleted', drop);
    };
  }, [socket, matchId]);

  // Follow new messages unless the reader has scrolled up.
  useEffect(() => {
    if (pinned.current) list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [messages]);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    const body = draft.trim();
    if (!body || !socket) return;
    setSending(true);
    setError(null);
    try {
      const reply = await socket.timeout(8000).emitWithAck('chat:send', { matchId, body });
      if (reply.ok) {
        setDraft('');
        pinned.current = true;
      } else setError(reply.error);
    } catch {
      setError('Your message was not sent. Check your connection.');
    }
    setSending(false);
  };

  const remove = (id: number) =>
    api(`/admin/chat/${id}`, { method: 'DELETE', token }).catch((err) => setError(messageOf(err)));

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
        {messages.length === 0 && <li className="text-muted">No messages yet. Say hello.</li>}
        {messages.map((m) => (
          <li key={m.id} className="flex gap-2 text-[15px] leading-snug">
            <span className="min-w-0 flex-1 break-words">
              <b className={m.username === user?.username ? 'text-cherry' : ''}>{m.username}</b>
              {m.isAdmin && <span className="ml-1 text-sm text-muted">(scorer)</span>} {m.body}
            </span>
            {user?.role === 'admin' && (
              <button onClick={() => remove(m.id)} className="shrink-0 text-sm text-muted underline">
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
            />
            <button className="btn" disabled={sending || !connected || !draft.trim()}>Send</button>
          </form>
        ) : (
          ready && <LoginPrompt to="to join the chat." />
        )}
        {error && <p role="alert" className="mt-2 text-sm text-cherry">{error}</p>}
      </div>
    </div>
  );
}
