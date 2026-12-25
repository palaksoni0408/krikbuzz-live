import { API_URL } from './api';
import type { LiveEvent } from './types';

const PING_MS = 25_000;
const SILENT_MS = 40_000;
/** A `since` past the last ball: only what happens from now on. */
export const FROM_NOW = 2 ** 31 - 1;

/**
 * Follows a match over a WebSocket and reconnects by itself. `since` is asked
 * for on every connect, so the server sends exactly the balls that were missed.
 */
export function follow(
  matchId: string,
  { since, onEvent, onStatus }: {
    since: () => number;
    onEvent: (event: LiveEvent) => void;
    onStatus?: (connected: boolean) => void;
  },
): () => void {
  let ws: WebSocket;
  let closed = false;
  let attempts = 0;
  let lastHeard = 0;
  let retry: ReturnType<typeof setTimeout>;

  const open = () => {
    clearTimeout(retry);
    lastHeard = Date.now();
    const url = `${API_URL.replace(/^http/, 'ws')}/ws?matchId=${encodeURIComponent(matchId)}&since=${since()}`;
    const socket = new WebSocket(url);
    ws = socket;
    socket.onmessage = (e) => {
      if (socket !== ws) return;
      lastHeard = Date.now();
      const event = JSON.parse(e.data) as LiveEvent;
      if (event.type === 'ready') {
        attempts = 0;
        onStatus?.(true);
      }
      onEvent(event);
    };
    socket.onclose = () => {
      if (closed || socket !== ws) return;
      onStatus?.(false);
      // Spread out, so a restart doesn't bring everyone back in one instant.
      const delay = Math.min(1000 * 2 ** attempts++, 15_000) * (0.5 + Math.random() / 2);
      retry = setTimeout(open, delay);
    };
  };

  const heartbeat = setInterval(() => {
    if (ws.readyState !== WebSocket.OPEN) return;
    // A phone that changed networks can hold a dead line open for minutes.
    if (Date.now() - lastHeard > SILENT_MS) reopen();
    else ws.send('ping');
  }, PING_MS);
  const reopen = () => {
    const old = ws;
    onStatus?.(false);
    open();
    old.close();
  };
  const wake = () => {
    if (document.visibilityState !== 'visible') return;
    if (ws.readyState > WebSocket.OPEN || Date.now() - lastHeard > SILENT_MS) reopen();
  };
  const lost = () => onStatus?.(false);
  window.addEventListener('online', reopen);
  window.addEventListener('offline', lost);
  document.addEventListener('visibilitychange', wake);
  open();

  return () => {
    closed = true;
    clearTimeout(retry);
    clearInterval(heartbeat);
    window.removeEventListener('online', reopen);
    window.removeEventListener('offline', lost);
    document.removeEventListener('visibilitychange', wake);
    ws.close();
  };
}
