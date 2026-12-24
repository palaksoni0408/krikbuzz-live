'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent } from 'react';
import { messageOf } from '@/lib/api';
import { useSession } from '@/lib/session';

export default function LoginPage() {
  return (
    <Suspense>
      <Login />
    </Suspense>
  );
}

function Login() {
  const router = useRouter();
  const requested = useSearchParams().get('next') ?? '/';
  // Only paths on this site, never "//elsewhere.com".
  const next = /^\/(?![/\\])/.test(requested) ? requested : '/';
  const { signIn } = useSession();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const signingUp = mode === 'register';

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await signIn(mode, String(form.get('username')).trim(), String(form.get('password')));
      router.replace(next);
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-sm py-6">
      <h1 className="font-score text-3xl font-semibold">{signingUp ? 'Create an account' : 'Log in'}</h1>
      <p className="mt-1 text-muted">You need an account to predict, chat and ask questions.</p>
      <form onSubmit={submit} className="mt-5 space-y-4">
        <div>
          <label htmlFor="username" className="mb-1 block font-medium">Username</label>
          <input
            id="username" name="username" className="field" required autoComplete="username"
            autoCapitalize="none" spellCheck={false}
            {...(signingUp && { minLength: 3, maxLength: 20, pattern: '[A-Za-z0-9_]+', title: 'Letters, numbers and underscores' })}
          />
          {signingUp && <p className="mt-1 text-sm text-muted">Other fans will see this. 3 to 20 letters, numbers or underscores.</p>}
        </div>
        <div>
          <label htmlFor="password" className="mb-1 block font-medium">Password</label>
          <input
            id="password" name="password" type="password" className="field" required
            minLength={signingUp ? 8 : undefined}
            autoComplete={signingUp ? 'new-password' : 'current-password'}
          />
          {signingUp && <p className="mt-1 text-sm text-muted">At least 8 characters. There's no reset, so save it somewhere.</p>}
        </div>
        {error && <p role="alert" className="text-cherry">{error}</p>}
        <button className="btn w-full" disabled={busy}>
          {busy ? 'One moment…' : signingUp ? 'Create account' : 'Log in'}
        </button>
      </form>
      <button
        onClick={() => {
          setMode(signingUp ? 'login' : 'register');
          setError(null);
        }}
        className="mt-4 min-h-11 font-semibold text-cherry underline underline-offset-4"
      >
        {signingUp ? 'I already have an account' : 'Create an account instead'}
      </button>
    </div>
  );
}
