import type { MatchState } from '@/lib/types';

export function Ball({ symbol, animate }: { symbol: string; animate?: boolean }) {
  const look = symbol.startsWith('W')
    ? 'bg-cherry text-white'
    : /^[46]$/.test(symbol)
      ? 'bg-willow text-ink'
      : symbol === '0'
        ? 'border border-chalk/40 text-chalk'
        : 'bg-slab-raised text-white';
  return (
    <span
      className={`flex h-9 min-w-9 items-center justify-center rounded-full px-2 font-score text-lg font-semibold ${look} ${animate ? 'ball-in' : ''}`}
    >
      {symbol === '0' ? <span aria-label="0">•</span> : symbol}
    </span>
  );
}

export function Scoreboard({ state }: { state: MatchState }) {
  const { match, innings, current, previousResult } = state;
  const now = innings.at(-1);
  const first = innings.length > 1 ? innings[0] : null;

  if (!now) {
    return (
      <section className="rounded-lg bg-slab p-5 text-white">
        <h1 className="font-score text-3xl font-semibold leading-tight">{match.name}</h1>
        <p className="mt-2 text-chalk">
          {match.venue}, {match.overs} overs a side. The match hasn't started yet.
        </p>
      </section>
    );
  }

  const status = now.result
    ? now.result
    : current?.runsNeeded != null
      ? `${now.team.name} need ${current.runsNeeded} from ${current.ballsLeft} balls`
      : first || !current
        ? `${now.bowlingTeam.name} need ${now.runs + 1} to win`
        : `${now.team.name} batting first`;

  return (
    <section aria-label="Score" className="overflow-hidden rounded-lg bg-slab text-white">
      <div className="p-4 sm:p-5">
        <h1 className="text-sm text-chalk">
          {match.name}, {match.venue}
        </h1>
        <div className="mt-3 flex items-end justify-between gap-3">
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-lg font-semibold">
              <span aria-hidden className="size-3 shrink-0 rounded-full ring-2 ring-white/70" style={{ background: now.team.color }} />
              <span className="truncate">{now.team.name}</span>
            </p>
            <p className="font-score text-7xl font-bold leading-[0.95] tabular-nums sm:text-8xl">
              {now.runs}
              <span className="text-chalk">/{now.wickets}</span>
            </p>
          </div>
          <dl className="shrink-0 space-y-0.5 text-right font-score text-lg tabular-nums">
            <Stat label="Overs" value={`${now.overs} / ${match.overs}`} />
            <Stat label="Run rate" value={now.runRate.toFixed(2)} />
            {current?.requiredRate != null && <Stat label="Needed" value={current.requiredRate.toFixed(2)} />}
          </dl>
        </div>
        <p className="mt-2 font-medium text-willow">{status}</p>
        {!first && previousResult && <p className="mt-1 text-sm text-chalk">Last game: {previousResult}</p>}
        {first && (
          <p className="mt-1 text-sm text-chalk">
            {first.team.name} made {first.runs}/{first.wickets} in {first.overs} overs
          </p>
        )}
      </div>

      {current && (
        <div className="border-t border-white/10 bg-black/15 p-4 sm:px-5">
          <div className="flex items-center justify-between text-sm text-chalk">
            <span>
              Over {current.over + 1}
              {current.freeHit && <b className="ml-2 text-willow">Free hit</b>}
            </span>
            <span>{current.overRuns} off the over</span>
          </div>
          <div className="mt-2 flex min-h-9 flex-wrap gap-1.5">
            {current.thisOver.map((b, i) => (
              <Ball key={`${current.innings}-${current.over}-${i}`} symbol={b.symbol} animate={i === current.thisOver.length - 1} />
            ))}
            {current.thisOver.length === 0 && <span className="self-center text-sm text-chalk">Waiting for the first ball</span>}
          </div>
          <div className="mt-4 grid gap-x-8 gap-y-1.5 text-[15px] sm:grid-cols-2">
            <div className="space-y-1.5">
              {[current.striker, current.nonStriker].map(
                (b, i) =>
                  b && (
                    <p key={b.playerId} className="flex justify-between gap-3">
                      <span className="truncate">
                        {b.name}
                        {i === 0 && <span className="ml-1.5 text-willow" title="On strike">*<span className="sr-only"> on strike</span></span>}
                      </span>
                      <span className="shrink-0 tabular-nums">
                        <b>{b.runs}</b> <span className="text-chalk">({b.balls})</span>
                      </span>
                    </p>
                  ),
              )}
            </div>
            {current.bowler && (
              <p className="flex justify-between gap-3">
                <span className="truncate">{current.bowler.name}</span>
                <span className="shrink-0 tabular-nums">
                  <b>{current.bowler.wickets}/{current.bowler.runs}</b>{' '}
                  <span className="text-chalk">({current.bowler.overs})</span>
                </span>
              </p>
            )}
          </div>
          <p className="mt-3 text-sm text-chalk">
            Partnership: {current.partnership.runs} off {current.partnership.balls}{' '}
            {current.partnership.balls === 1 ? 'ball' : 'balls'}
          </p>
        </div>
      )}
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="inline text-chalk">{label} </dt>
      <dd className="inline font-semibold">{value}</dd>
    </div>
  );
}
