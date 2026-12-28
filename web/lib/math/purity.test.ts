import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * `lib/math` is imported by the indexer by relative path (its own repository, `web/lib/math/*.ts`), so it must
 * stay pure: relative imports with their `.ts` extension (Node's type stripping resolves no aliases and no
 * extensionless paths), nothing from React, Next, wagmi, react-query or the `@/` alias, and no environment.
 */
const dir = __dirname;
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
const importsOf = (source: string): string[] => [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);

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

  it('imports only relative .ts files (or the generated contract constants), never an alias or a framework', () => {
    for (const file of files) {
      const source = fs.readFileSync(path.join(dir, file), 'utf8');
      for (const spec of importsOf(source)) {
        expect(spec, `${file} imports ${spec}`).toMatch(/^\.\.?\/.*\.ts$/);
        expect(spec, `${file} imports ${spec}`).not.toMatch(/react|next|wagmi|tanstack|viem|^@\//);
        if (spec.startsWith('../')) expect(spec).toMatch(/^\.\.\/contracts\/generated\//);
      }
      expect(source, `${file} reads process.env`).not.toMatch(/process\.env/);
    }
  });
});
