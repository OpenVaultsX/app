import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The data-source protocol is closed (APP_MAP "Data sources"): components and page hooks depend on the entity hooks
 * and the domain models (`@/lib/data`) only, never on a concrete source. This greps the imports.
 */

const root = path.resolve(__dirname, '..', '..');

/** Imports that name a source or the indexer's own shapes. */
const FORBIDDEN = [
  /@\/lib\/indexer\//,
  /@\/lib\/data\/indexer\b/,
  /@\/lib\/data\/direct\b/,
  /@\/lib\/data\/(entities|resolver|health|protocol|reads|inputs)\b/,
  /lib\/vaults\/indexer(Hook)?\b/,
  /providers\/indexer\b/,
];

function sourceFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory())
      return entry.name === 'node_modules' || entry.name.startsWith('.') ? [] : sourceFiles(full);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

const importsOf = (source: string): string[] =>
  [...source.matchAll(/(?:from\s+|import\s*\(\s*|import\s+type\s*\(\s*)['"]([^'"]+)['"]/g)].map((m) => m[1]);

describe('data sources stay behind lib/data', () => {
  it('no component, page or page hook imports a concrete source or the indexer model', () => {
    const offenders: string[] = [];
    for (const dir of ['components', 'app', 'ui', 'lib/hooks']) {
      for (const file of sourceFiles(path.join(root, dir))) {
        const source = fs.readFileSync(file, 'utf8');
        for (const spec of importsOf(source)) {
          if (FORBIDDEN.some((re) => re.test(spec))) offenders.push(`${path.relative(root, file)}: ${spec}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the direct sources never import the indexer, and the indexer sources never import the direct ones', () => {
    const direct = fs.readFileSync(path.join(root, 'lib/data/direct/sources.ts'), 'utf8');
    const indexer = fs.readFileSync(path.join(root, 'lib/data/indexer/sources.ts'), 'utf8');
    expect(importsOf(direct).filter((s) => /indexer/.test(s))).toEqual([]);
    expect(importsOf(indexer).filter((s) => /direct|lib\/hooks/.test(s))).toEqual([]);
  });
});
