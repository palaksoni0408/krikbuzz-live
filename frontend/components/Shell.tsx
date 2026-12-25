'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { useSession } from '@/lib/session';
import { OfflineBanner } from './OfflineBanner';

export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const { user, ready, signOut } = useSession();
  const links = [
    { href: '/', label: 'Matches', on: path === '/' || path.startsWith('/match') },
    { href: '/leaderboard', label: 'Leaderboard', on: path === '/leaderboard' },
    ...(user?.role === 'admin' ? [{ href: '/admin', label: 'Admin', on: path === '/admin' }] : []),
  ];

  return (
    <div className="flex min-h-dvh flex-col">
      <a href="#main" className="sr-only focus:not-sr-only focus:p-3">Skip to the match</a>
      <header className="border-b border-line bg-white">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-6 px-4">
          <Link href="/" className="py-3 font-score text-2xl font-bold leading-none">
            Krikbuzz <span className="text-cherry">Live</span>
          </Link>
          <div className="ml-auto flex items-center gap-3 text-sm sm:order-last">
            {user ? (
              <>
                <span className="max-w-32 truncate">{user.name}</span>
                <button onClick={signOut} className="min-h-11 text-muted underline-offset-4 hover:underline">
                  Log out
                </button>
              </>
            ) : (
              ready && (
                <Link
                  href={path === '/login' ? '/login' : `/login?next=${encodeURIComponent(path)}`}
                  className="flex min-h-11 items-center font-semibold text-cherry"
                >
                  Log in
                </Link>
              )
            )}
          </div>
          <nav className="-mx-4 flex w-[calc(100%+2rem)] gap-5 border-t border-line px-4 sm:mx-0 sm:w-auto sm:border-0 sm:px-0">
            {links.map((l) => (
              <Link
                key={l.href}
                href={l.href}
                aria-current={l.on ? 'page' : undefined}
                className={`flex min-h-11 items-center border-b-2 font-medium ${l.on ? 'border-cherry' : 'border-transparent text-muted hover:text-ink'}`}
              >
                {l.label}
              </Link>
            ))}
          </nav>
        </div>
      </header>
      <OfflineBanner />
      <main id="main" className="mx-auto w-full max-w-5xl flex-1 px-4 py-5">{children}</main>
      <footer className="mx-auto w-full max-w-5xl px-4 pb-8 pt-4 text-sm text-muted">
        Demo matches are simulated. Their teams and players are invented.
      </footer>
    </div>
  );
}
