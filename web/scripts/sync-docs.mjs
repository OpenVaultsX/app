#!/usr/bin/env node
// Builds the contract reference shown on /docs from the compiler's output: ABI for exact signatures, userdoc/devdoc
// for the NatSpec comments, and the source for line numbers and modifiers. Writes lib/contracts/generated/docs.ts.
// Run after `forge build` with `npm run contracts:sync`.

import fs from 'node:fs';
import path from 'node:path';

const web = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const contracts = path.resolve(web, '../contracts');
const out = path.join(web, 'lib/contracts/generated/docs.ts');

// In reading order: what a depositor meets first, then the platform, then the libraries.
// OpenVault's state variables live in OpenVaultBase, and the code of its forwarded functions (with their modifiers)
// in OpenVaultOps, OpenVaultQueue, OpenVaultStop or OpenVaultHolders.
const CONTRACTS = [
  [
    'OpenVault',
    'src/OpenVault.sol',
    {
      base: 'src/OpenVaultBase.sol',
      forward: ['src/OpenVaultOps.sol', 'src/OpenVaultQueue.sol', 'src/OpenVaultStop.sol', 'src/OpenVaultHolders.sol'],
    },
  ],
  ['VaultFactory', 'src/VaultFactory.sol'],
  ['FeeRouter', 'src/FeeRouter.sol'],
  ['ReferralRouter', 'src/ReferralRouter.sol'],
  ['VaultAccountFactory', 'src/VaultAccountFactory.sol'],
  ['VaultAccount', 'src/VaultAccount.sol'],
  ['VaultProfileRegistry', 'src/VaultProfileRegistry.sol'],
  ['CoreValuation', 'src/libraries/CoreValuation.sol'],
  ['CoreOrders', 'src/libraries/CoreOrders.sol'],
  ['CoreRecovery', 'src/libraries/CoreRecovery.sol'],
];

// Modifiers worth telling a reader about, and how to say them.
const ACCESS = {
  onlyOwner: 'owner only',
  onlyLeader: 'leader only',
  initializer: 'once, at creation',
  notEmergency: 'not in emergency',
  whenActivated: 'after activation',
};

const srcText = (rel) => fs.readFileSync(path.join(contracts, rel), 'utf8');
const allSrc = (() => {
  const walk = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const full = path.join(dir, e.name);
      return e.isDirectory() ? walk(full) : e.name.endsWith('.sol') ? [full] : [];
    });
  return walk(path.join(contracts, 'src')).map((file) => ({
    rel: path.relative(contracts, file),
    text: fs.readFileSync(file, 'utf8'),
  }));
})();

/** Line and full header (up to the opening brace) of `function name(` in a file, or null. */
function header(text, name) {
  const lines = text.split('\n');
  const i = lines.findIndex((line) => new RegExp(`^\\s*function\\s+${name}\\s*\\(`).test(line));
  if (i < 0) return null;
  let head = '';
  for (let j = i; j < lines.length; j++) {
    head += ` ${lines[j].trim()}`;
    if (/[{;]/.test(lines[j])) break;
  }
  return {
    line: i + 1,
    head: head
      .replace(/\s*\{.*$/, '')
      .replace(/;$/, '')
      .trim(),
  };
}

/** Where an event or error is declared in our sources (contracts, interfaces, types). */
function declared(kind, name) {
  for (const { rel, text } of allSrc) {
    const i = text.split('\n').findIndex((line) => new RegExp(`^\\s*${kind}\\s+${name}\\s*\\(`).test(line));
    if (i >= 0) return { file: rel, line: i + 1 };
  }
  return null;
}

const clean = (s) => (s ?? '').replace(/\s+/g, ' ').trim();

/** The NatSpec written right above a line, read from the source (for what the ABI does not carry). */
function natspecAbove(lines, i) {
  const notes = [];
  for (let j = i - 1; j >= 0 && /^\s*\/\/\//.test(lines[j]); j--) notes.unshift(lines[j].replace(/^\s*\/\/\/\s?/, ''));
  const text = notes.join(' ');
  return {
    notice: clean(/@notice/.test(text) ? text.match(/@notice\s*([^@]*)/)?.[1] : text.split('@')[0]),
    details: clean(text.match(/@dev\s*([^@]*)/)?.[1]),
  };
}

/** Line and declaration of a public state variable or constant, or null. */
function stateVar(text, name) {
  const lines = text.split('\n');
  const i = lines.findIndex(
    (line) => !/^\s*function\b/.test(line) && new RegExp(`\\bpublic\\b[^;(]*\\b${name}\\s*[;=]`).test(line),
  );
  return i < 0 ? null : { line: i + 1, head: lines[i].trim().replace(/;$/, ''), ...natspecAbove(lines, i) };
}
const sigOf = (item) => `${item.name}(${item.inputs.map((input) => input.type).join(',')})`;

const docs = CONTRACTS.map(([name, file, extra = {}]) => {
  const artifact = JSON.parse(
    fs.readFileSync(path.join(contracts, 'out', path.basename(file), `${name}.json`), 'utf8'),
  );
  const meta = typeof artifact.metadata === 'string' ? JSON.parse(artifact.metadata) : artifact.metadata;
  const user = meta.output.userdoc ?? {};
  const dev = meta.output.devdoc ?? {};
  const text = srcText(file);
  const contractLine =
    text
      .split('\n')
      .findIndex((line) => new RegExp(`^\\s*(abstract\\s+)?(contract|library)\\s+${name}\\b`).test(line)) + 1;

  const own = [];
  const getters = [];
  const inherited = [];
  for (const item of artifact.abi.filter((entry) => entry.type === 'function')) {
    const found = header(text, item.name);
    if (!found) {
      const variable = stateVar(text, item.name) ?? (extra.base ? stateVar(srcText(extra.base), item.name) : null);
      if (variable) getters.push({ name: item.name, ...variable, type: item.outputs.map((o) => o.type).join(', ') });
      else inherited.push(item.name);
      continue;
    }
    const forwarded = (extra.forward ?? []).map((file) => header(srcText(file), item.name)).find(Boolean) ?? null;
    const signature = sigOf(item);
    const u = user.methods?.[signature] ?? {};
    const d = dev.methods?.[signature] ?? {};
    const access = Object.entries(ACCESS)
      .filter(([modifier]) => new RegExp(`\\b${modifier}\\b`).test(forwarded?.head ?? found.head))
      .map(([, label]) => label);
    const above = natspecAbove(text.split('\n'), found.line - 1);
    own.push({
      name: item.name,
      line: found.line,
      head: found.head,
      mutability: item.stateMutability,
      access,
      notice: clean(u.notice) || above.notice,
      details: clean(d.details) || above.details,
      params: item.inputs.map((input) => ({ name: input.name, type: input.type, doc: clean(d.params?.[input.name]) })),
      returns: item.outputs.map((output, i) => ({
        name: output.name,
        type: output.type,
        doc: clean(d.returns?.[output.name || `_${i}`]),
      })),
    });
  }
  // Library functions are internal, so the ABI does not list them: read them from the source with their NatSpec.
  if (/^\s*library\b/m.test(text)) {
    const lines = text.split('\n');
    lines.forEach((line, i) => {
      const fn = line.match(/^\s*function\s+(\w+)\s*\(/);
      if (!fn || fn[1].startsWith('_') || own.some((f) => f.name === fn[1])) return;
      const found = header(text, fn[1]);
      own.push({
        name: fn[1],
        line: i + 1,
        head: found.head,
        mutability: /\bview\b/.test(found.head) ? 'view' : /\bpure\b/.test(found.head) ? 'pure' : 'nonpayable',
        access: [],
        ...natspecAbove(lines, i),
        params: [],
        returns: [],
      });
    });
  }
  own.sort((a, b) => a.line - b.line);
  getters.sort((a, b) => a.line - b.line);

  const events = artifact.abi
    .filter((entry) => entry.type === 'event')
    .map((item) => ({ item, at: declared('event', item.name) }))
    .filter(({ at }) => at)
    .map(({ item, at }) => ({
      name: item.name,
      signature: `${item.name}(${item.inputs.map((input) => `${input.type}${input.indexed ? ' indexed' : ''} ${input.name}`).join(', ')})`,
      notice: clean(user.events?.[sigOf(item)]?.notice),
      ...at,
    }));
  const errors = artifact.abi
    .filter((entry) => entry.type === 'error')
    .map((item) => ({ item, at: declared('error', item.name) }))
    .filter(({ at }) => at)
    .map(({ item, at }) => ({
      name: item.name,
      signature: `${item.name}(${item.inputs.map((input) => `${input.type} ${input.name}`.trim()).join(', ')})`,
      notice: clean(user.errors?.[sigOf(item)]?.[0]?.notice),
      ...at,
    }));

  return {
    name,
    kind: /^\s*library\b/m.test(text.split('\n')[contractLine - 1] ?? '') ? 'library' : 'contract',
    file,
    line: contractLine,
    // Contract-level NatSpec: from the compiler when it has it, otherwise from the comment above the declaration.
    notice: clean(user.notice) || natspecAbove(text.split('\n'), contractLine - 1).notice,
    details: clean(dev.details) || natspecAbove(text.split('\n'), contractLine - 1).details,
    functions: own,
    getters,
    inherited: [...new Set(inherited)].sort(),
    events,
    errors,
  };
});

fs.writeFileSync(
  out,
  `// Generated by scripts/sync-docs.mjs from the compiler's ABI and NatSpec — do not edit.

export type DocParam = { name: string; type: string; doc: string };
export type DocFunction = {
  name: string;
  line: number;
  head: string;
  mutability: string;
  access: string[];
  notice: string;
  details: string;
  params: DocParam[];
  returns: DocParam[];
};
export type DocItem = { name: string; signature: string; notice: string; file: string; line: number };
export type DocContract = {
  name: string;
  kind: 'contract' | 'library';
  file: string;
  line: number;
  notice: string;
  details: string;
  functions: DocFunction[];
  getters: { name: string; line: number; head: string; type: string; notice: string; details: string }[];
  inherited: string[];
  events: DocItem[];
  errors: DocItem[];
};

export const CONTRACT_DOCS: DocContract[] = ${JSON.stringify(docs, null, 2)};
`,
);
console.log(
  `docs: ${docs.map((c) => `${c.name} ${c.functions.length}f/${c.getters.length}g/${c.events.length}e/${c.errors.length}err`).join(', ')}`,
);
