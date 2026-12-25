'use client';

import { use, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Ask } from '@/components/Ask';
import { Chat } from '@/components/Chat';
import { Commentary } from '@/components/Commentary';
import { Loading, Problem } from '@/components/Loading';
import { Predictions } from '@/components/Predictions';
import { Scoreboard } from '@/components/Scoreboard';
import { Scorecard } from '@/components/Scorecard';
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
  const m = useMatch(id);
  const [tab, setTab] = useState<Tab>('balls');

  if (!m.state) {
    return m.error ? <Problem retry={m.retry}>{m.error}</Problem> : <Loading what="the match" tall />;
  }
  const { state } = m;
  const last = m.balls[0];
  const live = state.match.status === 'live';

  // Arrow keys move between tabs, as screen reader users expect.
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    const shown = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role=tab]')].filter((b) => b.offsetParent);
    const next = shown[(shown.indexOf(document.activeElement as HTMLButtonElement) + step + shown.length) % shown.length];
    next.focus();
    next.click();
  };

  return (
    <>
      <p className="sr-only" aria-live="polite">
        {last && (last.wicket || last.runsOffBat === 4 || last.runsOffBat === 6) ? last.commentary : ''}
      </p>
      {live && !m.connected && (
        <p role="status" className="mb-3 flex flex-wrap items-center justify-between gap-x-4 rounded-md bg-willow/30 px-4 py-2 text-sm">
          {m.stale
            ? 'This is the last score saved on this device.'
            : 'Reconnecting. Any balls you missed will be filled in.'}
          {m.error && <button onClick={m.retry} className="min-h-11 font-semibold underline">Try again</button>}
        </p>
      )}
      <Scoreboard state={state} />

      <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
        <div className={`rounded-lg border border-line bg-white ${tab === 'chat' ? 'max-lg:rounded-b-none max-lg:border-b-0' : ''}`}>
          <div role="tablist" aria-label="Match details" onKeyDown={onKey} className="flex border-b border-line">
            {TABS.map((t) => (
              <button
                key={t.id}
                role="tab"
                id={`tab-${t.id}`}
                aria-selected={tab === t.id}
                aria-controls={`panel-${t.id}`}
                tabIndex={tab === t.id ? 0 : -1}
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
            <Commentary items={m.balls} hasOlder={m.hasOlder} loadOlder={m.loadOlder} />
          </Panel>
          <Panel id="card" show={tab === 'card'}>
            <Scorecard innings={state.innings} />
          </Panel>
          <Panel id="predict" show={tab === 'predict'}>
            <Predictions state={state} predictions={m.predictions} ballAt={m.ballAt} reload={m.loadPredictions} />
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
          <Chat matchId={id} messages={m.chat} watching={m.watching} reload={m.loadChat} />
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
  children: ReactNode;
}) {
  // Panels stay mounted so a question or draft survives a tab change.
  return (
    <div id={`panel-${id}`} role="tabpanel" aria-labelledby={`tab-${id}`} className={`p-4 ${show ? '' : className || 'hidden'}`}>
      {children}
    </div>
  );
}
