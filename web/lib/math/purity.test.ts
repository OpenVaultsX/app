import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * `lib/math` is imported by the indexer by relative path (its own repository, `web/lib/math/*.ts`): the modules it
 * names must stay here. What they may import is checked by ESLint (the lib/math override in eslint.config.mjs).
 */
const dir = __dirname;
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));

describe('lib/math stays importable by the indexer', () => {
  it('has at least the modules the parity doc names', () => {
    for (const name of [
      'units',
      'series',
      'returns',
      'drawdown',
      'portfolio',
      'depositors',
      'flows',
      'fees',
      'stake',
      'tvl',
      'exposure',
      'account',
      'record',
      'thresholds',
      'ranking',
      'risk',
      'figures',
      'holdings',
    ])
      expect(files).toContain(`${name}.ts`);
  });
});
