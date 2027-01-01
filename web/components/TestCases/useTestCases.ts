'use client';

import { testCases } from '@/lib/config/testCases';
import { useVaultStats } from '@/lib/data';

/** The mainnet test cases with each vault's live figures. */
export function useTestCases() {
  const { byAddress } = useVaultStats();
  return { list: testCases(), byAddress };
}
