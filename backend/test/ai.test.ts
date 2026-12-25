import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Model } from '../src/ai.js';
import { REFUSAL, detectIntent } from '../src/ask.js';
import { moderate } from '../src/moderation.js';
import {
  Fan, fakeModel, freshDatabase, loginAdmin, manualMatch, signup, startServer, until, type Server,
} from './helpers.js';

let s: Server;
let admin: string;
let asha: string;
let m: Awaited<ReturnType<typeof manualMatch>>;
let striker: string;
const down: Model['json'] = () => Promise.reject(new Error('AI is down'));
let reply: Model['json'] = down;

beforeAll(async () => {
  s = await startServer(await freshDatabase('ai'), { model: fakeModel((r) => reply(r)) });
  admin = await loginAdmin(s);
  asha = await signup(s, 'asha');
  m = await manualMatch(s, admin);
  striker = (await m.ball({ runsBat: 4 })).body.ball.batter;
  await m.over([6, 2]);
});
afterAll(() => s?.close());
beforeEach(() => {
  reply = down;
});
const ask = async (question: string) =>
  (await s.call('POST', `/matches/${m.id}/ask`, asha, { question })).body;
const settled = async (matchId: string) => {
  const { rowCount } = await s.pool.query(
    `SELECT 1 FROM ball_commentary c JOIN balls b ON b.id = c.ball_id
     WHERE b.match_id = $1 AND c.status IN ('pending', 'working')`,
    [matchId],
  );
  return rowCount === 0;
};
const isWording = (r: { system: string }) => r.system.startsWith('Answer a cricket');

describe('Ask the Match', () => {
  it('answers from the database when AI is down', async () => {
    const res = await ask('Who is the top scorer?');
    expect(res).toMatchObject({ intent: 'top_scorer', model: null, facts: { name: striker, runs: 12 } });
    expect(res.answer).toContain(`${striker} is the top scorer with 12 off 3 balls`);
  });
  it('uses AI wording only when it sticks to the facts', async () => {
    reply = async () => ({ answer: `${striker} leads the way with 12.` });
    expect(await ask('Who is the top scorer?')).toMatchObject({ answer: `${striker} leads the way with 12.`, model: 'fake-ai' });
    reply = async () => ({ answer: `${striker} has 57 and a strike rate of 300.` });
    expect(await ask('What is the run rate?')).toMatchObject({ model: null, answer: expect.stringContaining('24 an over') });
  });
  it('refuses what the data cannot answer, whatever AI says', async () => {
    let worded = false;
    reply = async (r) => {
      if (isWording(r)) worded = true;
      return { intent: 'unknown', answer: 'Probably 42.' };
    };
    for (const q of ['What was the crowd attendance?', 'How many runs did Sachin Tendulkar score?', 'how many runs did smith make?']) {
      expect(await ask(q)).toMatchObject({ answer: REFUSAL, facts: null });
    }
    expect(worded).toBe(false);
    expect(REFUSAL).toBe("I don't have enough match data to answer that question.");
  });
});

describe('intent rules', () => {
  const players = [{ id: 7, name: 'Asha Rao' }];
  it.each([
    ['Who is ahead right now?', 'chase'],
    ['Who is the top scorer?', 'top_scorer'],
    ['How many wickets have fallen?', 'wickets_fallen'],
    ['What is the current run rate?', 'run_rate'],
    ['Who has the best bowling figures?', 'best_bowler'],
    ['Who is batting?', 'current_batters'],
    ['Who is bowling?', 'current_bowler'],
    ['How many sixes have been hit?', 'boundaries'],
    ['How many runs came in over 3?', 'over_runs'],
    ['Who won the toss?', 'toss'],
    ['How did the last wicket fall?', 'last_wicket'],
    ['How many runs has Rao scored?', 'player'],
    ["What's the score?", 'score'],
    ['Will it rain tomorrow?', null],
  ])('%s', (question, intent) => {
    expect(detectIntent(question, players, ['Harbour Kings']).intent).toBe(intent);
  });
});

describe('commentary', () => {
  it('keeps scoring when AI is down', async () => {
    const live = await manualMatch(s, admin);
    const fan = await Fan.open(s, live.id);
    await live.over([1, 0, 4, 0, 0, 1]);
    await until(() => fan.seqs.length === 6, 'all six balls');
    expect(fan.of('ball').every((b) => b.commentary.length > 5)).toBe(true);
    await until(() => settled(live.id), 'the queue to give up');
    fan.leave();
  });
  it('replaces lines later, and drops ones that contradict the ball', async () => {
    const live = await manualMatch(s, admin);
    const fan = await Fan.open(s, live.id);
    reply = async ({ prompt, system }) => {
      if (!system.startsWith('You are a cricket')) return {};
      return {
        items: JSON.parse(prompt).map((b: any) => ({
          seq: b.seq, text: b.runsOffBat === 4 ? `${b.batter} threads it through the covers.` : 'Out! What a catch.',
        })),
      };
    };
    await live.over([4, 0]);
    await until(() => fan.of('commentary').length, 'AI commentary');
    await until(() => settled(live.id), 'the queue to empty');
    const { commentary } = (await s.call('GET', `/matches/${live.id}/commentary`)).body;
    expect(commentary.map((b: any) => b.aiCommentary)).toEqual([false, true]);
    expect(commentary[0].commentary).not.toContain('Out!');
    fan.leave();
  });
  it('writes an innings summary with three highlights', async () => {
    const live = await manualMatch(s, admin, 1);
    const fan = await Fan.open(s, live.id);
    reply = async ({ system }) => {
      if (!system.startsWith('You write the report')) throw new Error('busy');
      return { summary: 'A brisk start set up the chase nicely.', highlights: ['Clean hitting.', 'Tight bowling.', 'No wickets lost.'] };
    };
    await live.over([1, 1, 1, 1, 1, 1]);
    // The numbers-only summary is there at once.
    expect((await s.call('GET', `/matches/${live.id}`)).body.innings[0].summary.highlights).toHaveLength(3);
    await until(() => fan.of('summary').length, 'the AI summary');
    expect((await s.call('GET', `/matches/${live.id}/innings`)).body.innings[0].summary).toContain('brisk start');
    fan.leave();
  });
});

describe('moderation', () => {
  it('blocks what AI flags, and falls back to the word rules', async () => {
    expect(await moderate('subtle insult', fakeModel(async () => ({ allowed: false, reason: 'Insult' })))).toMatchObject({ allowed: false });
    expect(await moderate('Great over!', fakeModel())).toMatchObject({ allowed: true, model: 'rules' });
  });
  it.each(['f*ck off', 'you are an idiot', 'tum chutiya ho', 'kill yourself', 'sh1t bowling you moron'])('blocks "%s"', async (text) => {
    expect((await moderate(text, null)).allowed).toBe(false);
  });
  it.each([
    'What a shot!', 'Terrible bowling, he should be dropped', 'That was a killer yorker', 'Kya shot hai bhai!',
    'Smashed it into the stands', 'They were robbed there', 'Classic innings from the skipper', 'He murdered that ball',
  ])('allows "%s"', async (text) => {
    expect((await moderate(text, null)).allowed).toBe(true);
  });
});
