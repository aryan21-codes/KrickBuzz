import type { Metadata, Viewport } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Krikbuzz Live — Real-Time Cricket Match Centre',
  description: 'Sub-second live cricket scoreboard, AI commentary, over predictions, fan chat, and grounded Ask the Match.',
  manifest: '/manifest.json',
};

export const viewport: Viewport = {
  themeColor: '#065f46',
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-[#f4f7f5] text-slate-900">{children}</body>
    </html>
  );
}
