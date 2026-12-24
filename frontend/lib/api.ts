export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000').replace(/\/$/, '');

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Calls the backend. Reads are retried for over a minute, because a free
 * server that has gone to sleep takes about that long to wake up.
 */
export async function api<T>(
  path: string,
  { method = 'GET', token, body }: { method?: string; token?: string | null; body?: unknown } = {},
): Promise<T> {
  const deadline = Date.now() + (method === 'GET' ? 80_000 : 0);
  for (;;) {
    let failure: ApiError;
    try {
      const res = await fetch(`${API_URL}/api${path}`, {
        method,
        headers: {
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const data = await res.json().catch(() => null);
      if (res.ok) return data as T;
      failure = new ApiError(res.status, data?.error ?? 'The server had a problem. Try again.');
      if (res.status < 502) throw failure;
    } catch (err) {
      if (err instanceof ApiError) throw err;
      failure = new ApiError(0, 'Can\'t reach the server. Check your connection and try again.');
    }
    if (Date.now() >= deadline) throw failure;
    await wait(3000);
  }
}

export const messageOf = (err: unknown) =>
  err instanceof Error ? err.message : 'Something went wrong. Try again.';
