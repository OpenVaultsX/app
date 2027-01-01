#!/usr/bin/env node
// Indexes the Solidity sources so the site can link a contract, function, parameter or test to its exact line in the
// public contracts repository. Writes lib/contracts/generated/sources.json (read on the server by lib/docs/sources.ts).
// Run with `npm run contracts:sync`.

import fs from 'node:fs';
import path from 'node:path';

const web = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const contracts = path.resolve(web, '../contracts');
const out = path.join(web, 'lib/contracts/generated/sources.json');

function solFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    // Interfaces repeat the contracts' signatures; mocks and helpers are not what a reader wants to land on.
    if (entry.isDirectory()) return ['mocks', 'utils', 'interfaces'].includes(entry.name) ? [] : solFiles(full);
    return entry.name.endsWith('.sol') ? [full] : [];
  });
}

const sources = {};
const seen = {};
const add = (key, entry) => {
  seen[key] = (seen[key] ?? 0) + 1;
  // A bare name that appears in several contracts (deposit, withdraw) is ambiguous: only the qualified key stays.
  if (seen[key] > 1) delete sources[key];
  else sources[key] = entry;
};

for (const file of [...solFiles(path.join(contracts, 'src')), ...solFiles(path.join(contracts, 'test'))]) {
  const rel = path.relative(contracts, file);
  // In tests only the tests themselves are worth linking, not handler helpers named like vault functions.
  const isTest = rel.startsWith('test/');
  let owner = '';
  let inStruct = '';
  fs.readFileSync(file, 'utf8')
    .split('\n')
    .forEach((text, i) => {
      const line = i + 1;
      const sig = text.trim().replace(/\s*\{$/, '');
      const type = text.match(/^\s*(?:abstract\s+)?(contract|library|interface|struct)\s+(\w+)/);
      if (type && !(isTest && type[1] === 'struct')) {
        if (type[1] === 'struct') inStruct = type[2];
        else owner = type[2];
        add(type[2], { file: rel, line, sig });
        return;
      }
      if (inStruct) {
        if (/^\s*\}/.test(text)) inStruct = '';
        const field = text.match(/^\s*[\w[\]]+(?:\s+\w+)?\s+(\w+);/);
        if (field) {
          add(`${inStruct}.${field[1]}`, { file: rel, line, sig });
          add(field[1], { file: rel, line, sig });
        }
        return;
      }
      const fn = text.match(/^\s*function\s+(\w+)\s*\(/);
      if (fn && (!isTest || /^(test|invariant_)/.test(fn[1]))) {
        if (owner) add(`${owner}.${fn[1]}`, { file: rel, line, sig });
        add(fn[1], { file: rel, line, sig });
      }
    });
}

const sorted = Object.fromEntries(Object.entries(sources).sort(([a], [b]) => a.localeCompare(b)));
fs.writeFileSync(out, `${JSON.stringify(sorted, null, 2)}\n`);
console.log(`sources: ${Object.keys(sorted).length} symbols → ${path.relative(web, out)}`);
