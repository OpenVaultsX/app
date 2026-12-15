'use client';

import React, { ReactNode, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { WagmiProvider } from 'wagmi';

import TermsAcceptanceProvider from '@/components/TermsAcceptance/TermsAcceptance';
import { wagmiConfig } from '@/lib/config/wagmi';
import { ThemeContext, useThemeState } from '@/lib/theme';

export default function Providers({ children }: { children: ReactNode }) {
  const theme = useThemeState();
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 5_000 } } }));

  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <ThemeContext.Provider value={theme}>
          <TermsAcceptanceProvider>{children}</TermsAcceptanceProvider>
        </ThemeContext.Provider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}
