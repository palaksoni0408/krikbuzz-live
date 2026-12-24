'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Loading } from '@/components/Loading';
import { Scoreboard } from '@/components/Scoreboard';
import { api, messageOf } from '@/lib/api';
import { useSession } from '@/lib/session';
import type { Match, Snapshot, Team } from '@/lib/types';

type Outcome = {
  runsBat?: number;
  extraType?: 'wide' | 'noball' | 'bye' | 'legbye';
  extraRuns?: number;
  wicketType?: string;
  nonStrikerOut?: boolean;
};

export default function AdminPage() {
  const { user, ready } = useSession();
  if (!ready) return <Loading what="scoring" />;
  if (user?.role !== 'admin') {
    return <p className="py-16 text-center">Scoring is for admins. Log in with the admin account.</p>;
  }
  return <Scoring />;
}

function Scoring() {
  const { token } = useSession();
  const [teams, setTeams] = useState<Team[]>([]);
  const [matches, setMatches] = useState<Match[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    () =>
      api<{ matches: Match[] }>('/matches')
        .then((r) => setMatches(r.matches.filter((m) => m.source === 'manual')))
        .catch((err) => setError(messageOf(err))),
    [],
  );
  useEffect(() => {
    load();
    api<{ teams: Team[] }>('/admin/teams', { token })
      .then((r) => setTeams(r.teams))
      .catch((err) => setError(messageOf(err)));
  }, [load, token]);

  const create = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const { id } = await api<{ id: string }>('/admin/matches', {
        method: 'POST',
        token,
        body: {
          teamAId: Number(f.get('a')), teamBId: Number(f.get('b')),
          venue: f.get('venue'), overs: Number(f.get('overs')),
        },
      });
      await load();
      setOpenId(id);
    } catch (err) {
      setError(messageOf(err));
    }
    setBusy(false);
  };

  const teamSelect = (name: string, label: string, index: number) => (
    <label className="block font-medium">
      {label}
      <select key={teams.length} name={name} defaultValue={teams[index]?.id} className="field mt-1 font-normal">
        {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
      </select>
    </label>
  );

  if (openId) {
    return (
      <>
        <button onClick={() => { setOpenId(null); load(); }} className="btn-quiet mb-4">All scored matches</button>
        <Scorer id={openId} />
      </>
    );
  }
  return (
    <div className="grid gap-8 md:grid-cols-2">
      <section>
        <h1 className="font-score text-3xl font-semibold">Matches you score</h1>
        <ul className="mt-3 space-y-2">
          {matches.map((m) => (
            <li key={m.id}>
              <button onClick={() => setOpenId(m.id)} className="w-full rounded-lg border border-line bg-white p-4 text-left hover:border-ink">
                <b>{m.title}</b>
                <span className="block text-sm text-muted">
                  {m.venue}. {m.status === 'live' ? 'Live now' : m.status === 'upcoming' ? 'Not started' : m.result}
                </span>
              </button>
            </li>
          ))}
          {!matches.length && <li className="text-muted">None yet. Create one to start scoring ball by ball.</li>}
        </ul>
      </section>
      <section>
        <h2 className="font-score text-2xl font-semibold">New match</h2>
        <form onSubmit={create} className="mt-3 space-y-4">
          {teamSelect('a', 'First team', 0)}
          {teamSelect('b', 'Second team', 1)}
          <label className="block font-medium">Venue<input name="venue" required minLength={2} maxLength={60} className="field mt-1 font-normal" /></label>
          <label className="block font-medium">Overs a side<input name="overs" type="number" min={1} max={20} defaultValue={5} required className="field mt-1 font-normal" /></label>
          {error && <p role="alert" className="text-cherry">{error}</p>}
          <button className="btn" disabled={busy || !teams.length}>Create match</button>
        </form>
      </section>
    </div>
  );
}

function Scorer({ id }: { id: string }) {
  const { token } = useSession();
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [bowler, setBowler] = useState('');
  const [extra, setExtra] = useState<Outcome['extraType'] | ''>('');
  const [wicket, setWicket] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Snapshot>(`/matches/${id}`).then(setSnap).catch((err) => setError(messageOf(err)));
  }, [id]);

  const act = async (method: string, path: string, body?: unknown) => {
    setBusy(true);
    setError(null);
    try {
      setSnap(await api<Snapshot>(`/admin/matches/${id}${path}`, { method, token, body }));
      setExtra('');
      setWicket('');
    } catch (err) {
      setError(messageOf(err));
    }
    setBusy(false);
  };

  if (!snap) return error ? <p role="alert">{error}</p> : <Loading what="the match" />;
  const { match, current } = snap;

  if (match.status === 'upcoming') {
    return (
      <section>
        <h1 className="font-score text-3xl font-semibold">{match.title}</h1>
        <form
          className="mt-4 max-w-sm space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            act('POST', '/start', { winnerId: Number(f.get('toss')), battingFirstId: Number(f.get('bat')) });
          }}
        >
          {([['toss', 'Who won the toss?'], ['bat', 'Who bats first?']] as const).map(([name, label]) => (
            <label key={name} className="block font-medium">
              {label}
              <select name={name} className="field mt-1 font-normal">
                {[match.teamA, match.teamB].map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </label>
          ))}
          <button className="btn" disabled={busy}>Start match</button>
          {error && <p role="alert" className="text-cherry">{error}</p>}
        </form>
      </section>
    );
  }

  const options = current?.nextBowlers ?? [];
  const chosen = options.some((b) => String(b.id) === bowler) ? bowler : String(options[0]?.id ?? '');
  const bowl = (runs: number) => {
    const outcome: Outcome = {};
    if (extra === 'wide') outcome.extraRuns = runs + 1;
    else if (extra === 'bye' || extra === 'legbye') outcome.extraRuns = runs;
    else outcome.runsBat = runs;
    if (extra) outcome.extraType = extra;
    if (extra === 'noball') outcome.extraRuns = 1;
    if (wicket) {
      outcome.wicketType = wicket.replace('-non', '');
      outcome.nonStrikerOut = wicket === 'runout-non';
    }
    act('POST', '/balls', { bowlerId: Number(chosen), ...outcome });
  };

  return (
    <div className="space-y-4">
      <Scoreboard snapshot={snap} />
      {match.status === 'live' && (
        <div className="space-y-4 rounded-lg border border-line bg-white p-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <label className="block font-medium">
              Bowler
              <select className="field mt-1 font-normal" value={chosen} onChange={(e) => setBowler(e.target.value)}>
                {options.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </label>
            <label className="block font-medium">
              Extra
              <select className="field mt-1 font-normal" value={extra} onChange={(e) => setExtra(e.target.value as typeof extra)}>
                <option value="">None</option>
                <option value="wide">Wide</option>
                <option value="noball">No-ball</option>
                <option value="bye">Bye</option>
                <option value="legbye">Leg bye</option>
              </select>
            </label>
            <label className="block font-medium">
              Wicket
              <select className="field mt-1 font-normal" value={wicket} onChange={(e) => setWicket(e.target.value)}>
                <option value="">None</option>
                <option value="bowled">Bowled</option>
                <option value="caught">Caught</option>
                <option value="lbw">LBW</option>
                <option value="stumped">Stumped</option>
                <option value="runout">Run out, striker</option>
                <option value="runout-non">Run out, non-striker</option>
              </select>
            </label>
          </div>
          <div>
            <p className="font-medium">
              {extra === 'wide' || extra === 'noball' ? 'Runs on top of the penalty' : 'Runs'}{' '}
              <span className="font-normal text-muted">(tapping a number records the ball)</span>
            </p>
            <div className="mt-2 grid grid-cols-7 gap-2">
              {[0, 1, 2, 3, 4, 5, 6].map((n) => (
                <button key={n} disabled={busy || ((extra === 'bye' || extra === 'legbye') && n === 0)} onClick={() => bowl(n)} className="btn px-0 font-score text-2xl">
                  {n}
                </button>
              ))}
            </div>
          </div>
          <button onClick={() => act('DELETE', '/balls/last')} disabled={busy} className="btn-quiet">Undo last ball</button>
          {error && <p role="alert" className="text-cherry">{error}</p>}
        </div>
      )}
      <p className="text-[15px]">{snap.commentary[0]?.text}</p>
    </div>
  );
}
