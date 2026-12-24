'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

export function LoginPrompt({ to }: { to: string }) {
  const path = usePathname();
  return (
    <p className="rounded-md bg-paper px-4 py-3 text-[15px]">
      <Link href={`/login?next=${encodeURIComponent(path)}`} className="font-semibold text-cherry underline underline-offset-4">
        Log in or sign up
      </Link>{' '}
      {to}
    </p>
  );
}
