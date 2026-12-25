'use client';

import { useEffect, useState } from 'react';

export function Loading({ what, tall = false }: { what: string; tall?: boolean }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 4000);
    return () => clearTimeout(t);
  }, []);
  return (
    <div role="status">
      <span className="sr-only">Loading {what}…</span>
      {slow && (
        <p className="mb-4 text-center text-sm text-muted">
          The server sleeps when nobody is watching. Waking it can take a minute.
        </p>
      )}
      <div aria-hidden className="space-y-4">
        {tall && <div className="skeleton h-72" />}
        {[0, 1, 2, 3].map((i) => <div key={i} className="skeleton h-14" />)}
      </div>
    </div>
  );
}

export function Problem({ children, retry }: { children: string; retry?: () => void }) {
  return (
    <div role="alert" className="py-16 text-center">
      <p>{children}</p>
      <button onClick={retry ?? (() => location.reload())} className="btn-quiet mt-4">
        Try again
      </button>
    </div>
  );
}
