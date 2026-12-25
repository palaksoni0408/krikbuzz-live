import { z } from 'zod';
import { onlyKnownNumbers, type Model } from './ai.js';
import type { Bus } from './bus.js';
import type { Pool } from './db.js';
import { formatOvers } from './engine.js';
import { log } from './log.js';

const BATCH = 12;
/** Commentary this old is not worth rewriting any more. */
const STALE = "interval '3 minutes'";
/** Work claimed by a server that died is picked up again. */
const ABANDONED = "interval '1 minute'";

const commentaryResult = z.object({
  items: z.array(z.object({ seq: z.number().int(), text: z.string().trim().min(5).max(220) })),
});
const summaryResult = z.object({
  summary: z.string().trim().min(20).max(500),
  highlights: z.array(z.string().trim().min(5).max(200)).length(3),
});

const COMMENTARY_SYSTEM = `You are a cricket commentator. For each ball in the data, write one lively sentence of at most 25 words.
Use only what the data says: the names, the runs, the extra and the wicket. Describe the shot if you like, but never state a score, a milestone, a statistic or anything else that is not in the data.
Return one item for every seq. Plain text, no emoji.`;

const SUMMARY_SYSTEM = `You write the report on a cricket innings from its data.
Give a summary of two or three sentences and exactly three highlights of one sentence each.
Use only facts and numbers that are in the data. Plain text, no emoji.`;

/** Catches a line that contradicts its ball, such as a wicket that never fell. */
export function matchesBall(
  text: string,
  ball: { wicket_type: string | null; runs_bat: number },
): boolean {
  const out = /\b(out!|wicket|bowled him|caught behind|departs|dismissed|walks back|stumps (are )?(shattered|cartwheel))/i.test(text);
  if (out && !ball.wicket_type) return false;
  if (/\b(six!|for six|maximum)\b/i.test(text) && ball.runs_bat !== 6) return false;
  if (/\b(four!|for four)\b/i.test(text) && ball.runs_bat !== 4) return false;
  return true;
}

/**
 * Writes AI commentary and summaries in the background. Its queue is the
 * tables themselves, so scoring never waits for it and a restart loses nothing.
 */
export class AiWorker {
  private stopped = false;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> = Promise.resolve();

  constructor(
    private pool: Pool,
    private bus: Bus,
    private models: { commentary: Model | null; writing: Model | null },
    private watching: (matchId: string) => number,
    private gapMs: number,
  ) {}

  start() {
    const run = () => {
      this.running = this.tick().finally(() => {
        // Balls that arrive in the gap share the next request.
        if (!this.stopped) this.timer = setTimeout(run, Math.max(this.gapMs, 250));
      });
    };
    run();
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }

  async tick() {
    await this.summaries().catch((err) => log.warn('Summary not written', { error: String(err) }));
    await this.commentary().catch((err) => log.warn('Commentary not written', { error: String(err) }));
  }

  async queueDepth(): Promise<number> {
    const { rows } = await this.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ball_commentary WHERE status IN ('pending', 'working')`,
    );
    return rows[0]!.n;
  }

  private async commentary() {
    await this.pool.query(
      `UPDATE ball_commentary SET status = 'fallback', updated_at = now()
       WHERE status IN ('pending', 'working') AND ($1 OR created_at < now() - ${STALE})`,
      [this.models.commentary === null],
    );
    const model = this.models.commentary;
    if (!model) return;

    const { rows: waiting } = await this.pool.query<{ match_id: string }>(
      `SELECT DISTINCT b.match_id FROM ball_commentary c JOIN balls b ON b.id = c.ball_id
       WHERE c.status IN ('pending', 'working')`,
    );
    // Free quota is small, so it goes to matches that someone is watching.
    const matchId = waiting.map((r) => r.match_id).find((id) => this.watching(id) > 0);
    if (!matchId) return;

    const { rows: jobs } = await this.pool.query<{ ball_id: string }>(
      `UPDATE ball_commentary SET status = 'working', updated_at = now()
       WHERE ball_id IN (
         SELECT c.ball_id FROM ball_commentary c JOIN balls b ON b.id = c.ball_id
         WHERE b.match_id = $1
           AND (c.status = 'pending' OR (c.status = 'working' AND c.updated_at < now() - ${ABANDONED}))
         ORDER BY c.ball_id DESC LIMIT ${BATCH} FOR UPDATE OF c SKIP LOCKED)
       RETURNING ball_id`,
      [matchId],
    );
    if (!jobs.length) return;
    const ids = jobs.map((j) => j.ball_id);
    try {
      const { rows: balls } = await this.pool.query(
        `SELECT b.id, b.seq, b.over_number, b.ball_number, b.runs_bat, b.extras, b.extra_type,
           b.wicket_type, bat.name AS batter, bowl.name AS bowler, o.name AS dismissed, f.name AS fielder
         FROM balls b JOIN players bat ON bat.id = b.batter_id JOIN players bowl ON bowl.id = b.bowler_id
         LEFT JOIN players o ON o.id = b.dismissed_id LEFT JOIN players f ON f.id = b.fielder_id
         WHERE b.id = ANY($1::bigint[]) ORDER BY b.seq`,
        [ids],
      );
      const data = JSON.stringify(
        balls.map((b) => ({
          seq: b.seq,
          batter: b.batter,
          bowler: b.bowler,
          runsOffBat: b.runs_bat,
          extra: b.extra_type ? { type: b.extra_type, runs: b.extras } : null,
          wicket: b.wicket_type ? { how: b.wicket_type, out: b.dismissed, fielder: b.fielder } : null,
        })),
      );
      const { items } = commentaryResult.parse(
        await model.json({
          system: COMMENTARY_SYSTEM,
          prompt: data,
          schema: {
            type: 'object',
            properties: {
              items: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: { seq: { type: 'integer' }, text: { type: 'string' } },
                  required: ['seq', 'text'],
                },
              },
            },
            required: ['items'],
          },
          timeoutMs: 20_000,
        }),
      );
      const good = items.flatMap((item) => {
        const ball = balls.find((b) => b.seq === item.seq);
        return ball && matchesBall(item.text, ball) && onlyKnownNumbers(item.text, data)
          ? [{ id: ball.id as string, seq: item.seq, text: item.text }]
          : [];
      });
      // A ball undone in the meantime has no row left, so nothing is updated.
      const { rows: saved } = await this.pool.query<{ ball_id: string }>(
        `UPDATE ball_commentary c SET commentary = n.text, model = $3, status = 'ai', updated_at = now()
         FROM unnest($1::bigint[], $2::text[]) AS n (id, text) WHERE c.ball_id = n.id RETURNING c.ball_id`,
        [good.map((g) => g.id), good.map((g) => g.text), model.name],
      );
      const written = new Set(saved.map((r) => r.ball_id));
      const news = good.filter((g) => written.has(g.id)).map(({ seq, text }) => ({ seq, text }));
      if (news.length) await this.bus.publish(matchId, [{ type: 'commentary', items: news }]);
    } finally {
      // Whatever the model skipped or got wrong keeps its first line.
      await this.pool.query(
        `UPDATE ball_commentary SET status = 'fallback', updated_at = now()
         WHERE ball_id = ANY($1::bigint[]) AND status = 'working'`,
        [ids],
      );
    }
  }

  private async summaries() {
    const model = this.models.writing;
    const { rows: jobs } = await this.pool.query<{ innings_id: string }>(
      `UPDATE innings_summaries SET status = $1, updated_at = now()
       WHERE innings_id IN (
         SELECT innings_id FROM innings_summaries
         WHERE status = 'pending' OR (status = 'working' AND updated_at < now() - ${ABANDONED})
         ORDER BY innings_id DESC LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING innings_id`,
      [model ? 'working' : 'fallback'],
    );
    const id = jobs[0]?.innings_id;
    if (!model || !id) return;
    try {
      const facts = await inningsFacts(this.pool, id);
      const data = JSON.stringify(facts.data);
      const result = summaryResult.parse(
        await model.json({
          system: SUMMARY_SYSTEM,
          prompt: data,
          schema: {
            type: 'object',
            properties: {
              summary: { type: 'string' },
              highlights: { type: 'array', items: { type: 'string' }, minItems: 3, maxItems: 3 },
            },
            required: ['summary', 'highlights'],
          },
          timeoutMs: 25_000,
        }),
      );
      if (!onlyKnownNumbers([result.summary, ...result.highlights].join(' '), data)) {
        throw new Error('The summary used a number that is not in the data');
      }
      await this.pool.query(
        `UPDATE innings_summaries SET summary = $2, highlights = $3, model = $4, status = 'ai', updated_at = now()
         WHERE innings_id = $1`,
        [id, result.summary, JSON.stringify(result.highlights), model.name],
      );
      await this.bus.publish(facts.matchId, [
        {
          type: 'summary', innings: facts.innings, text: result.summary,
          highlights: result.highlights, model: model.name,
        },
      ]);
    } catch (err) {
      await this.pool.query(
        `UPDATE innings_summaries SET status = 'fallback', updated_at = now() WHERE innings_id = $1`,
        [id],
      );
      throw err;
    }
  }
}

async function inningsFacts(pool: Pool, inningsId: string) {
  const { rows } = await pool.query(
    `SELECT i.*, a.name AS batting, b.name AS bowling, m.overs AS max_overs
     FROM innings i JOIN matches m ON m.id = i.match_id
     JOIN teams a ON a.id = i.batting_team_id JOIN teams b ON b.id = i.bowling_team_id WHERE i.id = $1`,
    [inningsId],
  );
  const inn = rows[0];
  const batters = await pool.query(
    `SELECT p.name, sum(b.runs_bat)::int AS runs,
       (count(*) FILTER (WHERE b.extra_type IS DISTINCT FROM 'wide'))::int AS balls,
       (count(*) FILTER (WHERE b.runs_bat = 4))::int AS fours,
       (count(*) FILTER (WHERE b.runs_bat = 6))::int AS sixes
     FROM balls b JOIN players p ON p.id = b.batter_id WHERE b.innings_id = $1
     GROUP BY p.id ORDER BY runs DESC, balls LIMIT 4`,
    [inningsId],
  );
  const bowlers = await pool.query(
    `SELECT p.name,
       (count(*) FILTER (WHERE b.wicket_type IS NOT NULL AND b.wicket_type <> 'runout'))::int AS wickets,
       sum(b.runs_bat + CASE WHEN b.extra_type IN ('wide', 'noball') THEN b.extras ELSE 0 END)::int AS runs,
       (count(*) FILTER (WHERE b.is_legal))::int AS balls
     FROM balls b JOIN players p ON p.id = b.bowler_id WHERE b.innings_id = $1
     GROUP BY p.id ORDER BY wickets DESC, runs LIMIT 3`,
    [inningsId],
  );
  const best = await pool.query(
    `SELECT over_number + 1 AS over, sum(runs_bat + extras)::int AS runs FROM balls
     WHERE innings_id = $1 GROUP BY over_number ORDER BY runs DESC, over_number LIMIT 1`,
    [inningsId],
  );
  return {
    matchId: inn.match_id as string,
    innings: inn.innings_number as number,
    data: {
      battingTeam: inn.batting,
      bowlingTeam: inn.bowling,
      runs: inn.runs,
      wickets: inn.wickets,
      overs: formatOvers(inn.legal_balls),
      oversAllowed: inn.max_overs,
      target: inn.target,
      targetForNextInnings: inn.result ? null : inn.runs + 1,
      result: inn.result,
      topBatters: batters.rows,
      topBowlers: bowlers.rows.map(({ balls, ...b }) => ({ ...b, overs: formatOvers(balls) })),
      highestScoringOver: best.rows[0],
    },
  };
}
