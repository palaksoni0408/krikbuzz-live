import type { Metadata, Viewport } from 'next';
import { Barlow, Barlow_Condensed } from 'next/font/google';
import type { ReactNode } from 'react';
import { Shell } from '@/components/Shell';
import { SessionProvider } from '@/lib/session';
import { ServiceWorker } from '@/components/ServiceWorker';
import './globals.css';

const barlow = Barlow({ subsets: ['latin'], weight: ['400', '500', '600', '700'], variable: '--font-barlow' });
const condensed = Barlow_Condensed({
  subsets: ['latin'], weight: ['400', '600', '700'], variable: '--font-barlow-condensed',
});

export const metadata: Metadata = {
  title: 'Krikbuzz Live',
  description: 'Live cricket scores, ball-by-ball commentary, fan predictions, chat and match Q&A.',
};
export const viewport: Viewport = { themeColor: '#ffffff' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${barlow.variable} ${condensed.variable}`}>
      <body>
        <SessionProvider>
          <Shell>{children}</Shell>
        </SessionProvider>
        <ServiceWorker />
      </body>
    </html>
  );
}
