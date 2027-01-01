// docs.json: the contract reference shown on /docs and in the GitBook. The ABI gives the exact signatures, userdoc and
// devdoc the NatSpec, the AST the lines, headers, modifiers and the library functions the ABI does not carry.
import { toEventSelector, toFunctionSelector } from 'viem';

import { artifact, clean, contractNode, filesUnder, natspec, signatureOf, unit } from './compiler.mjs';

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

const basename = (file) =>
  file
    .split('/')
    .pop()
    .replace(/\.sol$/, '');
const selector = (item) => toFunctionSelector(signatureOf(item)).slice(2);

/** A function's header as written, from `function` to its body, on one line. */
function head(file, fn) {
  const u = unit(file);
  const [start, end] = u.range(fn);
  const text = u.text(start, fn.body ? u.range(fn.body)[0] : end);
  return text
    .split('\n')
    .map((line) => line.trim())
    .join(' ')
    .trim()
    .replace(/;$/, '');
}

/** A state variable's declaration as written, on one line. */
function declaration(file, variable) {
  const u = unit(file);
  return u
    .text(...u.range(variable))
    .split('\n')
    .map((line) => line.trim())
    .join(' ');
}

const members = (file, name, type) => contractNode(file, name).nodes.filter((n) => n.nodeType === type);

/** Every event or error declared in src (contracts, interfaces, types) by selector, the first in path order. */
function declarations(type, key) {
  const found = {};
  for (const file of filesUnder('src')) {
    const walk = (nodes) => {
      for (const node of nodes) {
        if (node.nodeType === type) found[node[key]] ??= { file, line: unit(file).line(node) };
        if (node.nodeType === 'ContractDefinition') walk(node.nodes);
      }
    };
    walk(unit(file).ast.nodes);
  }
  return found;
}

export function contractDocs() {
  const events = declarations('EventDefinition', 'eventSelector');
  const errors = declarations('ErrorDefinition', 'errorSelector');

  return CONTRACTS.map(([name, file, extra = {}]) => {
    const { abi, userdoc: user, devdoc: dev } = artifact(file, name);
    const node = contractNode(file, name);
    const functions = members(file, name, 'FunctionDefinition');
    const variables = [
      ...members(file, name, 'VariableDeclaration').map((v) => [file, v]),
      ...(extra.base ? members(extra.base, basename(extra.base), 'VariableDeclaration') : []).map((v) => [
        extra.base,
        v,
      ]),
    ];
    const forwarded = (extra.forward ?? []).flatMap((f) => members(f, basename(f), 'FunctionDefinition'));

    const own = [];
    const getters = [];
    const inherited = [];
    for (const item of abi.filter((entry) => entry.type === 'function')) {
      const sel = selector(item);
      // A library's selectors name its struct parameters (`spotValue(TrackedSpot)`): there the name decides.
      const named = functions.filter((f) => f.name === item.name);
      const fn = functions.find((f) => f.functionSelector === sel) ?? (named.length === 1 ? named[0] : undefined);
      if (!fn) {
        const found = variables.find(([, v]) => v.visibility === 'public' && v.name === item.name);
        if (found) {
          const [where, v] = found;
          getters.push({
            name: item.name,
            line: unit(where).line(v),
            head: declaration(where, v),
            ...natspec(v),
            type: item.outputs.map((o) => o.type).join(', '),
          });
        } else inherited.push(item.name);
        continue;
      }
      const code = forwarded.find((f) => f.functionSelector === sel) ?? fn;
      const modifiers = code.modifiers.map((m) => m.modifierName.name);
      const signature = signatureOf(item);
      const u = user.methods?.[signature] ?? {};
      const d = dev.methods?.[signature] ?? {};
      const above = natspec(fn);
      own.push({
        name: item.name,
        line: unit(file).line(fn),
        head: head(file, fn),
        mutability: item.stateMutability,
        access: Object.entries(ACCESS)
          .filter(([modifier]) => modifiers.includes(modifier))
          .map(([, label]) => label),
        notice: clean(u.notice) || above.notice,
        details: clean(d.details) || above.details,
        params: item.inputs.map((input) => ({
          name: input.name,
          type: input.type,
          doc: clean(d.params?.[input.name]),
        })),
        returns: item.outputs.map((output, i) => ({
          name: output.name,
          type: output.type,
          doc: clean(d.returns?.[output.name || `_${i}`]),
        })),
      });
    }
    // Library functions are internal, so the ABI does not list them: read them from the AST with their NatSpec.
    if (node.contractKind === 'library') {
      for (const fn of functions) {
        if (fn.name.startsWith('_') || own.some((f) => f.name === fn.name)) continue;
        own.push({
          name: fn.name,
          line: unit(file).line(fn),
          head: head(file, fn),
          mutability: fn.stateMutability,
          access: [],
          ...natspec(fn),
          params: [],
          returns: [],
        });
      }
    }
    own.sort((a, b) => a.line - b.line);
    getters.sort((a, b) => a.line - b.line);

    const eventSig = (item) =>
      `${item.name}(${item.inputs.map((input) => `${input.type}${input.indexed ? ' indexed' : ''} ${input.name}`).join(', ')})`;
    const errorSig = (item) =>
      `${item.name}(${item.inputs.map((input) => `${input.type} ${input.name}`.trim()).join(', ')})`;
    const top = natspec(node);

    return {
      name,
      kind: node.contractKind === 'library' ? 'library' : 'contract',
      file,
      line: unit(file).line(node),
      // Contract-level NatSpec: from the compiler when it has it, otherwise from the comment on the declaration.
      notice: clean(user.notice) || top.notice,
      details: clean(dev.details) || top.details,
      functions: own,
      getters,
      inherited: [...new Set(inherited)].sort(),
      events: abi
        .filter((entry) => entry.type === 'event')
        .map((item) => ({ item, at: events[toEventSelector(signatureOf(item)).slice(2)] }))
        .filter(({ at }) => at)
        .map(({ item, at }) => ({
          name: item.name,
          signature: eventSig(item),
          notice: clean(user.events?.[signatureOf(item)]?.notice),
          ...at,
        })),
      errors: abi
        .filter((entry) => entry.type === 'error')
        .map((item) => ({ item, at: errors[selector(item)] }))
        .filter(({ at }) => at)
        .map(({ item, at }) => ({
          name: item.name,
          signature: errorSig(item),
          notice: clean(user.errors?.[signatureOf(item)]?.[0]?.notice),
          ...at,
        })),
    };
  });
}
