// Checks a running server from outside: node test/smoke.mjs https://api.example.com
// Makes one throwaway fan account and posts one chat message.
import { WebSocket } from 'ws';

const base = process.argv[2]?.replace(/\/$/, '');
if (!base) throw new Error('Usage: node test/smoke.mjs <backend address>');
const VIEWERS = 50;
const SECONDS = 45;
let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${detail}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const call = async (method, path, body, token) => {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};
const watch = (since) => {
  const viewer = { seqs: [], delays: [], types: {}, lines: [], live: false };
  viewer.ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws?matchId=demo&since=${since}`);
  viewer.ready = new Promise((resolve, reject) => {
    viewer.ws.on('error', reject);
    viewer.ws.on('message', (data) => {
      const e = JSON.parse(data);
      viewer.types[e.type] = (viewer.types[e.type] ?? 0) + 1;
      if (e.type === 'ready') resolve((viewer.live = true));
      if (e.type === 'commentary') viewer.lines.push(...e.items);
      if (e.type === 'ball') {
        viewer.seqs.push(e.seq);
        if (viewer.live) viewer.delays.push(Date.now() - Date.parse(e.timestamp));
      }
    });
  });
  return viewer;
};
const unbroken = (seqs) => seqs.every((s, i) => i === 0 || s === seqs[i - 1] + 1);

const health = await call('GET', '/health');
check('health', health.status === 200, JSON.stringify(health.body));
const start = (await call('GET', '/matches/demo')).body.match.lastSeq;

const viewers = Array.from({ length: VIEWERS }, () => watch(start));
await Promise.all(viewers.map((v) => v.ready));

const who = Math.random().toString(36).slice(2, 10);
const { body: account } = await call('POST', '/auth/signup', {
  name: 'Live check', email: `check-${who}@example.com`, password: `${who}-${who}`,
});
const { token } = account;
check('invalid login is 401', (await call('POST', '/auth/login', { email: `check-${who}@example.com`, password: 'x' })).status === 401);
check('fan cannot simulate: 403', (await call('POST', '/matches/demo/simulate', {}, token)).status === 403);
const predict = (bucket) => call('POST', '/matches/demo/predictions', { bucket }, token);
check('invalid bucket is 400', (await predict('7-9')).status === 400);
const both = [(await predict('6-10')).status, (await predict('6-10')).status];
check('second prediction is 409', both[0] === 201 && both[1] === 409, both.join());
const chat = (text) => call('POST', '/matches/demo/chat', { text }, token);
check('chat is stored', (await chat('Well bowled!')).status === 201);
check('abusive chat is 422', (await chat('you are an idiot')).status === 422);
for (const question of ['Who is ahead right now?', 'Who is the top scorer?', 'What was the crowd attendance?']) {
  const { body } = await call('POST', '/matches/demo/ask', { question }, token);
  check(`ask: ${question}`, !!body.answer, `[${body.model ?? 'no AI'}] ${body.answer}`);
}

// One viewer drops out and comes back for what it missed.
const quitter = watch(start);
await quitter.ready;
await wait(3000);
quitter.ws.close();
await wait(10_000);
const back = watch(quitter.seqs.at(-1));
await back.ready;
await wait(3000);
const all = [...quitter.seqs, ...back.seqs];
check('reconnect fills the gap', unbroken(all) && back.seqs.length > 3, `${quitter.seqs.length} + ${back.seqs.length} balls`);

await wait(SECONDS * 1000 - 16_000);
const delays = viewers.flatMap((v) => v.delays);
check(`${VIEWERS} viewers, no gap or repeat`, viewers.every((v) => v.seqs.length > 5 && unbroken(v.seqs)), `${Math.min(...viewers.map((v) => v.seqs.length))} balls each at least`);
check('every ball within a second', Math.max(...delays) < 1000, `slowest ${Math.max(...delays)} ms`);
const sorted = delays.sort((a, b) => a - b);
const at = (share) => sorted[Math.floor((sorted.length - 1) * share)];
console.log(`delay from storing to receiving: half under ${at(0.5)} ms, 95% under ${at(0.95)} ms`);
console.log('slowest per ball for one viewer:', viewers[0].delays.join(' '));
console.log('messages one viewer got:', JSON.stringify(viewers[0].types));
console.log('AI commentary:', viewers[0].lines.slice(0, 3).map((l) => l.text));
[...viewers, back].forEach((v) => v.ws.close());
console.log(failed ? `${failed} checks failed` : 'All checks passed');
process.exitCode = failed ? 1 : 0;
