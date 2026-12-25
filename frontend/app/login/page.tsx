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
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const signingUp = mode === 'signup';

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await signIn(mode, {
        ...(signingUp && { name: String(form.get('name')).trim() }),
        email: String(form.get('email')).trim(),
        password: String(form.get('password')),
      });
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
        {signingUp && (
          <div>
            <label htmlFor="name" className="mb-1 block font-medium">Name</label>
            <input id="name" name="name" className="field" required minLength={2} maxLength={40} autoComplete="nickname" />
            <p className="mt-1 text-sm text-muted">Other fans see this in chat and on the leaderboard.</p>
          </div>
        )}
        <div>
          <label htmlFor="email" className="mb-1 block font-medium">{signingUp ? 'Email' : 'Email or username'}</label>
          <input
            id="email" name="email" type={signingUp ? 'email' : 'text'} className="field" required
            autoComplete={signingUp ? 'email' : 'username'} autoCapitalize="none" spellCheck={false}
          />
          {signingUp && <p className="mt-1 text-sm text-muted">Only used to log in. Nobody else sees it.</p>}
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
          setMode(signingUp ? 'login' : 'signup');
          setError(null);
        }}
        className="mt-4 min-h-11 font-semibold text-cherry underline underline-offset-4"
      >
        {signingUp ? 'I already have an account' : 'Create an account instead'}
      </button>
    </div>
  );
}
