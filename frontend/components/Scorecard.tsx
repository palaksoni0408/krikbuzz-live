import type { Innings, Summary } from '@/lib/types';

const num = 'py-2 pl-2 text-right tabular-nums';

export function Scorecard({ innings }: { innings: Innings[] }) {
  if (!innings.length) {
    return <p className="py-10 text-center text-muted">The scorecard fills in once the match starts.</p>;
  }
  return (
    <div className="space-y-8">
      {[...innings].reverse().map((inn) => {
        const batted = inn.batting.filter((b) => b.status !== 'yet to bat');
        const waiting = inn.batting.filter((b) => b.status === 'yet to bat');
        const { extras } = inn;
        return (
          <section key={inn.number}>
            <h2 className="flex items-baseline justify-between gap-3 font-semibold">
              {inn.team.name}
              <span className="shrink-0 font-score text-2xl tabular-nums">
                {inn.runs}/{inn.wickets} <span className="text-base font-normal text-muted">({inn.overs})</span>
              </span>
            </h2>
            {inn.summary && <InningsSummary summary={inn.summary} />}
            <table className="mt-2 w-full text-[15px]">
              <thead>
                <tr className="border-b border-line text-sm text-muted">
                  <th className="py-1.5 text-left font-medium">Batter</th>
                  <th className={`${num} font-medium`}>R</th>
                  <th className={`${num} font-medium`}>B</th>
                  <th className={`${num} font-medium`}>4s</th>
                  <th className={`${num} font-medium`}>6s</th>
                  <th className={`${num} font-medium`}>SR</th>
                </tr>
              </thead>
              <tbody>
                {batted.map((b) => (
                  <tr key={b.playerId} className="border-b border-line/70 align-top">
                    <td className="py-2">
                      <span className="font-medium">{b.name}</span>
                      <span className="block text-sm text-muted">{b.dismissal ?? b.status}</span>
                    </td>
                    <td className={`${num} font-bold`}>{b.runs}</td>
                    <td className={num}>{b.balls}</td>
                    <td className={num}>{b.fours}</td>
                    <td className={num}>{b.sixes}</td>
                    <td className={num}>{b.strikeRate.toFixed(0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-2 text-[15px]">
              Extras <b>{extras.total}</b>{' '}
              <span className="text-muted">
                (w {extras.wide}, nb {extras.noball}, b {extras.bye}, lb {extras.legbye})
              </span>
            </p>
            {waiting.length > 0 && (
              <p className="mt-1 text-[15px] text-muted">
                {inn.status === 'completed' ? 'Did not bat' : 'Yet to bat'}: {waiting.map((b) => b.name).join(', ')}
              </p>
            )}
            {inn.fallOfWickets.length > 0 && (
              <p className="mt-1 text-[15px] text-muted">
                Fall of wickets:{' '}
                {inn.fallOfWickets.map((f) => `${f.runs}/${f.wicket} (${f.name}, ${f.over})`).join(', ')}
              </p>
            )}
            {inn.bowling.length > 0 && (
              <table className="mt-4 w-full text-[15px]">
                <thead>
                  <tr className="border-b border-line text-sm text-muted">
                    <th className="py-1.5 text-left font-medium">Bowler</th>
                    <th className={`${num} font-medium`}>O</th>
                    <th className={`${num} font-medium`}>M</th>
                    <th className={`${num} font-medium`}>R</th>
                    <th className={`${num} font-medium`}>W</th>
                    <th className={`${num} font-medium`}>Econ</th>
                  </tr>
                </thead>
                <tbody>
                  {inn.bowling.map((b) => (
                    <tr key={b.playerId} className="border-b border-line/70">
                      <td className="py-2 font-medium">{b.name}</td>
                      <td className={num}>{b.overs}</td>
                      <td className={num}>{b.maidens}</td>
                      <td className={num}>{b.runs}</td>
                      <td className={`${num} font-bold`}>{b.wickets}</td>
                      <td className={num}>{b.economy.toFixed(1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        );
      })}
    </div>
  );
}

function InningsSummary({ summary }: { summary: Summary }) {
  return (
    <div className="my-3 rounded-md bg-paper p-4">
      <p className="leading-relaxed">{summary.text}</p>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        {summary.highlights.map((h) => <li key={h}>{h}</li>)}
      </ul>
      <p className="mt-2 text-sm text-muted">
        {summary.model ? 'Written by AI from the scorecard.' : 'Made from the scorecard.'}
      </p>
    </div>
  );
}
