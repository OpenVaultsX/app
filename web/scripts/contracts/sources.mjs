// sources.json: where each contract, function, struct field and test is declared, so the site can link one to its
// exact line in the public contracts repository (read on the server by lib/docs/sources.ts). From the AST.
import { filesUnder, unit } from './compiler.mjs';

// Interfaces repeat the contracts' signatures; mocks and helpers are not what a reader wants to land on.
const SKIP = /\/(mocks|utils|interfaces)\//;

export function sourcesIndex() {
  const sources = {};
  const seen = {};
  const add = (key, entry) => {
    seen[key] = (seen[key] ?? 0) + 1;
    // A bare name that appears in several contracts (deposit, withdraw) is ambiguous: only the qualified key stays.
    if (seen[key] > 1) delete sources[key];
    else sources[key] = entry;
  };

  for (const file of [...filesUnder('src'), ...filesUnder('test')].filter((f) => !SKIP.test(f))) {
    const u = unit(file);
    // In tests only the tests themselves are worth linking, not handler helpers named like vault functions.
    const isTest = file.startsWith('test/');
    const at = (node) => ({ file, line: u.line(node), sig: u.lineText(node).replace(/\s*\{$/, '') });
    const struct = (node) => {
      if (isTest) return;
      add(node.name, at(node));
      for (const member of node.members) {
        add(`${node.name}.${member.name}`, at(member));
        add(member.name, at(member));
      }
    };
    // Skipping what forge's test preprocessor appends (helpers for dynamic linking).
    for (const node of u.ast.nodes.filter((n) => u.has(n))) {
      if (node.nodeType === 'StructDefinition') struct(node);
      if (node.nodeType !== 'ContractDefinition') continue;
      add(node.name, at(node));
      for (const member of node.nodes) {
        if (member.nodeType === 'StructDefinition') struct(member);
        if (member.nodeType !== 'FunctionDefinition' || member.kind !== 'function') continue;
        if (isTest && !/^(test|invariant_)/.test(member.name)) continue;
        add(`${node.name}.${member.name}`, at(member));
        add(member.name, at(member));
      }
    }
  }

  return Object.fromEntries(Object.entries(sources).sort(([a], [b]) => a.localeCompare(b)));
}
