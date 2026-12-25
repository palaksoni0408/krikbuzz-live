# Architecture

```mermaid
flowchart LR
  Sim[Simulator / hand scorer] -->|one transaction per ball| PG[(PostgreSQL)]
  Sim -->|after commit| Redis{{Redis Pub/Sub}}
  Redis --> A[Server A] & B[Server B]
  PG -->|replay| A & B
  A & B -->|WebSocket| Fans
  PG -->|pending rows| AI[AI worker] -->|better line| PG
  AI --> Redis
```

PostgreSQL is the only source of truth. Redis carries announcements and rate-limit counters, and everything still works if it loses them.

## A ball's life

1. The match row is locked and the ball gets `last_seq + 1`. The ball, the innings totals, over results, prediction points and a template commentary line are written in the same transaction.
2. Only after the commit is it published. Nobody hears of a ball that isn't stored.
3. Each server passes it to its own sockets. One publish serves any number of viewers, with no database read per viewer.
4. Later the AI worker may replace the commentary line.

## Why no ball is lost or repeated

A client connects to `/ws?matchId=demo&since=N`, where N is the last sequence number it has. The server:

1. joins it to the match first, and buffers live balls,
2. reads balls after N from PostgreSQL and sends them in order,
3. drains the buffer, skipping anything already sent,
4. passes live balls straight through.

Joining before reading closes the race: a ball that lands meanwhile is in the query, in the buffer, or in both and sent once. Each connection also checks that every live ball follows the one before. If a number is skipped, it reads the database again. Every two seconds each server compares its rooms with `matches.last_seq`, which finds balls whose broadcast was lost entirely, for example when the bowling server died straight after a commit. That does the job of an outbox table without one.

Undoing a hand-scored ball deletes it but never reuses its number, so a gap can only mean "undone".

## Predictions

Only the next over that hasn't started can be called. Predicting takes a shared lock on the match row that bowling locks exclusively, so a call either commits before the over's first ball or is refused. One call per person per over is a unique constraint. Points are written when the over ends; an over cut short by the end of an innings is void. The leaderboard is a query over those points, not a stored total that could drift.

## AI

| Use | When | If AI fails |
| --- | --- | --- |
| Commentary | in the background, up to 12 balls per request | the template line stays |
| Innings summary | in the background, at the end of an innings | a summary made from the numbers stays |
| Ask the Match | while the person waits | the same facts in a fixed sentence |
| Chat moderation | before a message is stored or sent | word rules decide alone |

The queue is the tables themselves (`status = 'pending'`), claimed with `FOR UPDATE SKIP LOCKED`. Scoring never waits for AI, and a restart loses nothing.

**Ask the Match** goes: question, intent, SQL, facts, wording. Rules find the intent, and AI is asked only when they can't. AI never answers from its own knowledge: it gets the facts and puts them in a sentence. A sentence with a number or player that isn't in the facts is thrown away. No facts means the fixed reply "I don't have enough match data to answer that question."

Commentary and summaries get the same number check, and a line that claims a wicket or boundary that didn't happen is dropped.

## Towards 100,000 viewers

This has been tested with 50 viewers on one server, and with two servers sharing Redis. Going far beyond needs measuring, but the shape is there: a ball costs one publish and one read per server, not per viewer; crowds that reconnect at the same point share one query; clients back off with random delays. The next steps would be more instances behind a load balancer, the simulator and AI worker in a process of their own, and a cache in front of the read endpoints.

## Left out on purpose

- **Stored player and team statistics.** They are worked out from the balls, so they can't disagree with them.
- **A job queue library.** The tables do that job at this size.
- **A logs table.** Logs are JSON lines on standard output, which Render collects.
