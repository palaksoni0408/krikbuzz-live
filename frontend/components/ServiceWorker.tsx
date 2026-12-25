'use client';

import { useEffect } from 'react';

/** Lets a match that was opened before open again without a connection. */
export function ServiceWorker() {
  useEffect(() => {
    if (process.env.NODE_ENV === 'production') navigator.serviceWorker?.register('/sw.js').catch(() => {});
  }, []);
  return null;
}
