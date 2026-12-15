import type { ReactNode } from 'react';

import './globals.scss';

// The root layout only passes children through; html/body live in app/[locale]/layout.tsx.
export default function RootLayout({ children }: { children: ReactNode }) {
  return children;
}
