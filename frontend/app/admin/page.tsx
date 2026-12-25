'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Loading } from '@/components/Loading';
import { Scoreboard } from '@/components/Scoreboard';
import { api, messageOf } from '@/lib/api';
import { useSession } from '@/lib/session';
import type { MatchState, MatchSummary, Team } from '@/lib/types';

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
  const { call } = useSession();
  const [teams, setTeams] = useState<Team[]>([]);
  const [matches, setMatches] = useState<MatchSummary[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    () =>
      api<{ matches: MatchSummary[] }>('/matches')
        .then((r) => setMatches(r.matches.filter((m) => !m.continuous)))
        .catch((err) => setError(messageOf(err))),
    [],
  );
  useEffect(() => {
    load();
    call<{ teams: Team[] }>('/admin/teams')
      .then((r) => setTeams(r.teams))
      .catch((err) => setError(messageOf(err)));
  }, [load, call]);

  const create = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const { id } = await call<{ id: string }>('/admin/matches', {
        method: 'POST',
        body: {
          team1Id: Number(f.get('a')), team2Id: Number(f.get('b')),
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
      <Simulations />
      <section>
        <h1 className="font-score text-3xl font-semibold">Matches you score</h1>
        <ul className="mt-3 space-y-2">
          {matches.map((m) => (
            <li key={m.id}>
              <button onClick={() => setOpenId(m.id)} className="w-full rounded-lg border border-line bg-white p-4 text-left hover:border-ink">
                <b>{m.name}</b>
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

interface Simulation {
  matchId: string;
  name: string;
  running: boolean;
  intervalMs: number;
  currentSeq: number;
  lastBallAt: string | null;
}

function Simulations() {
  const { call } = useSession();
  const [list, setList] = useState<Simulation[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    () =>
      call<{ simulations: Simulation[] }>('/admin/simulation/status')
        .then((r) => setList(r.simulations))
        .catch((err) => setError(messageOf(err))),
    [call],
  );
  useEffect(() => {
    load();
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [load]);

  const toggle = async (s: Simulation) => {
    setError(null);
    try {
      await call(`/matches/${s.matchId}/simulate${s.running ? '/stop' : ''}`, { method: 'POST' });
      await load();
    } catch (err) {
      setError(messageOf(err));
    }
  };

  return (
    <section className="md:col-span-2">
      <h2 className="font-score text-2xl font-semibold">Simulator</h2>
      <ul className="mt-3 space-y-2">
        {list?.map((s) => (
          <li key={s.matchId} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-white p-4">
            <span>
              <b>{s.name}</b>
              <span className="block text-sm tabular-nums text-muted">
                {s.running ? `Running, a ball every ${s.intervalMs / 1000} seconds` : 'Stopped'}. {s.currentSeq} balls so far.
              </span>
            </span>
            <button onClick={() => toggle(s)} className={s.running ? 'btn-quiet' : 'btn'}>
              {s.running ? 'Stop' : 'Start'}
            </button>
          </li>
        ))}
        {list?.length === 0 && <li className="text-muted">No match is simulated on this server.</li>}
      </ul>
      {error && <p role="alert" className="mt-2 text-cherry">{error}</p>}
    </section>
  );
}

function Scorer({ id }: { id: string }) {
  const { call } = useSession();
  const [snap, setSnap] = useState<MatchState | null>(null);
  const [bowler, setBowler] = useState('');
  const [extra, setExtra] = useState<Outcome['extraType'] | ''>('');
  const [wicket, setWicket] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<MatchState>(`/matches/${id}`).then(setSnap).catch((err) => setError(messageOf(err)));
  }, [id]);

  const act = async (method: string, path: string, body?: unknown) => {
    setBusy(true);
    setError(null);
    try {
      const res = await call<MatchState | { state: MatchState }>(`/admin/matches/${id}${path}`, { method, body });
      setSnap('state' in res ? res.state : res);
      setExtra('');
      setWicket('');
    } catch (err) {
      setError(messageOf(err));
    }
    setBusy(false);
  };

  if (!snap) return error ? <p role="alert">{error}</p> : <Loading what="the match" />;
  const { match } = snap;

  if (match.status === 'upcoming') {
    return (
      <section>
        <h1 className="font-score text-3xl font-semibold">{match.name}</h1>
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
                {[match.team1, match.team2].map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </label>
          ))}
          <button className="btn" disabled={busy}>Start match</button>
          {error && <p role="alert" className="text-cherry">{error}</p>}
        </form>
      </section>
    );
  }

  const options = snap.nextBowlers;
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
      <Scoreboard state={snap} />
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
    </div>
  );
}
