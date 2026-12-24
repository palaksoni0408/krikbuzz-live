'use client';

import { useEffect, useState } from 'react';

export function Loading({ what }: { what: string }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 4000);
    return () => clearTimeout(t);
  }, []);
  return (
    <div role="status" className="py-16 text-center text-muted">
      <p>Loading {what}…</p>
      {slow && (
        <p className="mx-auto mt-2 max-w-xs text-sm">
          The server sleeps when nobody is watching. Waking it can take a minute.
        </p>
      )}
    </div>
  );
}

export function Problem({ children }: { children: string }) {
  return (
    <div role="alert" className="py-16 text-center">
      <p>{children}</p>
      <button onClick={() => location.reload()} className="btn-quiet mt-4">
        Reload the page
      </button>
    </div>
  );
}
