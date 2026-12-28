import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import messages from './messages.json';

// Arrays are leaves: lists of strings, or of sections ({ title, body }) read whole with t.raw.
type Tree = { [key: string]: string | unknown[] | Tree };

function flatten(tree: Tree, prefix = ''): string[] {
  return Object.entries(tree).flatMap(([key, value]) =>
    typeof value === 'string' || Array.isArray(value) ? [`${prefix}${key}`] : flatten(value, `${prefix}${key}.`),
  );
}

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory())
      return entry.name === 'node_modules' || entry.name.startsWith('.') ? [] : sourceFiles(full);
    return /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.test.ts') ? [full] : [];
  });
}

const root = path.resolve(__dirname, '..');
const en = new Set(flatten(messages.en as Tree));

describe('messages', () => {
  it('defines every key the code uses', () => {
    const missing: string[] = [];
    for (const file of ['app', 'components'].flatMap((dir) => sourceFiles(path.join(root, dir)))) {
      const source = fs.readFileSync(file, 'utf8');
      // Every translator the file makes, under its own name: `const tf = useTranslations('Factsheet')` checks
      // `tf('…')` against Factsheet (a file with several namespaces used to be checked against the first only).
      const translators = [
        ...source.matchAll(
          /\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:await\s+)?(?:useTranslations|getTranslations)\('([A-Za-z]+)'\)/g,
        ),
      ].map(([, name, namespace]) => ({ name, namespace }));
      for (const { name, namespace } of translators) {
        const call = new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}\\('([A-Za-z.]+)'`, 'g');
        for (const [, key] of source.matchAll(call)) {
          if (!en.has(`${namespace}.${key}`)) missing.push(`${path.relative(root, file)}: ${namespace}.${key}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});
