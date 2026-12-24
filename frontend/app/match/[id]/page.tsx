'use client';

import Link from 'next/link';
import { use, useState } from 'react';
import { Ask } from '@/components/Ask';
import { Chat } from '@/components/Chat';
import { Commentary } from '@/components/Commentary';
import { Loading, Problem } from '@/components/Loading';
import { Predictions } from '@/components/Predictions';
import { Scoreboard } from '@/components/Scoreboard';
import { Scorecard } from '@/components/Scorecard';
import { useSession } from '@/lib/session';
import { useMatch } from '@/lib/useMatch';

const TABS = [
  { id: 'balls', label: 'Balls' },
  { id: 'card', label: 'Card' },
  { id: 'predict', label: 'Predict' },
  { id: 'ask', label: 'Ask' },
  // Chat has its own column on wide screens.
  { id: 'chat', label: 'Chat', narrowOnly: true },
] as const;
type Tab = (typeof TABS)[number]['id'];

export default function MatchPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { connected } = useSession();
  const m = useMatch(id);
  const [tab, setTab] = useState<Tab>('balls');

  if (!m.snapshot) return m.error ? <Problem>{m.error}</Problem> : <Loading what="the match" />;
  const { snapshot } = m;
  const last = m.commentary[0];

  return (
    <>
      <p className="sr-only" aria-live="polite">
        {last && (last.isWicket || last.isBoundary) ? last.text : ''}
      </p>
      {snapshot.match.status === 'live' && !connected && (
        <p role="status" className="mb-3 rounded-md bg-willow/30 px-4 py-2 text-sm">
          Reconnecting. The score may be a few balls behind.
        </p>
      )}
      <Scoreboard snapshot={snapshot} />
      {snapshot.match.status === 'completed' && (
        <Link href="/" className="mt-3 inline-flex min-h-11 items-center font-semibold text-cherry underline underline-offset-4">
          Find the next live match
        </Link>
      )}

      <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
        <div className={`rounded-lg border border-line bg-white ${tab === 'chat' ? 'max-lg:rounded-b-none max-lg:border-b-0' : ''}`}>
          <div role="tablist" aria-label="Match details" className="flex border-b border-line">
            {TABS.map((t) => (
              <button
                key={t.id}
                role="tab"
                id={`tab-${t.id}`}
                aria-selected={tab === t.id}
                aria-controls={`panel-${t.id}`}
                onClick={() => setTab(t.id)}
                className={`-mb-px min-h-12 flex-1 border-b-2 font-semibold ${
                  tab === t.id ? 'border-cherry' : 'border-transparent text-muted hover:text-ink'
                } ${'narrowOnly' in t ? 'lg:hidden' : ''}`}
              >
                {t.label}
              </button>
            ))}
          </div>
          {/* With chat selected, a wide screen still needs something here. */}
          <Panel id="balls" show={tab === 'balls'} className={tab === 'chat' ? 'hidden lg:block' : ''}>
            <Commentary items={m.commentary} hasOlder={m.hasOlder} loadOlder={m.loadOlder} />
          </Panel>
          <Panel id="card" show={tab === 'card'}>
            <Scorecard innings={snapshot.innings} />
          </Panel>
          <Panel id="predict" show={tab === 'predict'}>
            <Predictions matchId={id} questions={m.questions} reload={m.loadQuestions} />
          </Panel>
          <Panel id="ask" show={tab === 'ask'}>
            <Ask matchId={id} />
          </Panel>
        </div>
        <aside
          id="panel-chat"
          aria-label="Chat"
          className={`rounded-lg border border-line bg-white p-4 lg:sticky lg:top-4 lg:block ${
            tab === 'chat' ? 'max-lg:-mt-4 max-lg:rounded-t-none max-lg:border-t-0' : 'hidden'
          }`}
        >
          <Chat matchId={id} watching={m.watching} />
        </aside>
      </div>

      {m.won !== null && (
        <p role="status" className="ball-in fixed inset-x-4 bottom-4 mx-auto max-w-sm rounded-md bg-turf px-4 py-3 text-center font-semibold text-white shadow-lg">
          Good call. You won {m.won} points.
        </p>
      )}
    </>
  );
}

function Panel({
  id, show, className = '', children,
}: {
  id: Tab;
  show: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  // Panels stay mounted so a question or draft survives a tab change.
  return (
    <div id={`panel-${id}`} role="tabpanel" aria-labelledby={`tab-${id}`} className={`p-4 ${show ? '' : className || 'hidden'}`}>
      {children}
    </div>
  );
}
