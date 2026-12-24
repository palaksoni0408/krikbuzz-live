import Link from 'next/link';
import type { Match, Team } from '@/lib/types';

const startTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    weekday: 'short', hour: 'numeric', minute: '2-digit',
  });

export function MatchCard({ match }: { match: Match }) {
  const live = match.status === 'live';
  const row = (team: Team) => {
    const score = match.scores.find((s) => s.teamId === team.id);
    const lost = match.winnerId !== null && match.winnerId !== team.id;
    return (
      <div className={`flex items-baseline gap-2 ${lost ? 'text-muted' : ''}`}>
        <span aria-hidden className="size-2.5 shrink-0 self-center rounded-full" style={{ background: team.color }} />
        <span className="min-w-0 truncate font-medium">{team.name}</span>
        {score ? (
          <span className="ml-auto shrink-0 font-score text-2xl font-semibold leading-none tabular-nums">
            {score.runs}/{score.wickets}
            <span className="ml-1.5 text-base font-normal text-muted">({score.overs})</span>
          </span>
        ) : (
          live && <span className="ml-auto shrink-0 text-sm text-muted">Yet to bat</span>
        )}
      </div>
    );
  };
  return (
    <Link
      href={`/match/${match.id}`}
      className="block rounded-lg border border-line bg-white p-4 transition-colors hover:border-ink"
    >
      <p className="mb-3 flex items-center gap-2 text-sm text-muted">
        {live && <span className="rounded bg-cherry px-1.5 font-semibold text-white">Live</span>}
        <span className="truncate">
          {match.venue}, {match.overs} overs{match.source === 'simulated' ? ', demo' : ''}
        </span>
      </p>
      <div className="space-y-2">
        {row(match.teamA)}
        {row(match.teamB)}
      </div>
      {match.status !== 'live' && (
        <p className="mt-3 text-sm font-medium">
          {match.status === 'completed' ? match.result : `Starts around ${startTime(match.startsAt)}`}
        </p>
      )}
    </Link>
  );
}
