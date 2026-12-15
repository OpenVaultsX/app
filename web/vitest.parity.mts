import { defineConfig } from 'vitest/config';
import path from 'path';

// Parity tests against the local devnet (FOLLOW_PRICES=0 ./scripts/devnet.sh): the page's numbers vs the contracts.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['parity/**/*.parity.ts'],
    testTimeout: 120_000,
    hookTimeout: 120_000,
    fileParallelism: false,
    sequence: { concurrent: false },
  },
  resolve: { alias: { '@': path.resolve(import.meta.dirname, '.') } },
});
