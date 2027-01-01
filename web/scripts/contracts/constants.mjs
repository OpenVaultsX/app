// constants.ts: every numeric constant of the contracts the site reads, so the site never keeps its own copy of a rule.
// The values are the compiler's (contracts/test/vectors/Constants.t.sol writes contracts/constants.json); the list of
// constants, their order and their NatSpec come from the AST, and the two must name the same constants.
import fs from 'node:fs';
import path from 'node:path';

import { contractNode, contracts, docText, unit } from './compiler.mjs';
import { creationGas } from './gas.mjs';

// Values shared by every contract and library, declared once at file level; a getter `= Constants.X` reads one.
const SHARED_FILE = 'src/types/Constants.sol';

const GROUPS = {
  sharedConstants: SHARED_FILE,
  vaultConstants: 'src/OpenVaultBase.sol',
  queueConstants: 'src/OpenVaultQueue.sol',
  factoryConstants: 'src/VaultFactory.sol',
  accountConstants: 'src/VaultAccountFactory.sol',
  vaultAccountConstants: 'src/VaultAccount.sol',
  profileConstants: 'src/VaultProfileRegistry.sol',
  referralConstants: 'src/ReferralRouter.sol',
  ordersConstants: 'src/libraries/CoreOrders.sol',
  valuationConstants: 'src/libraries/CoreValuation.sol',
};

const WRITE = "WRITE_GENERATED=true forge test --match-path 'test/vectors/Constants.t.sol'";

/** The non-private uint constants declared in a contract (or at file level for the shared file), in source order. */
function declared(file, contract) {
  const nodes = file === SHARED_FILE ? unit(file).ast.nodes : contractNode(file, contract).nodes;
  return nodes.filter(
    (n) =>
      n.nodeType === 'VariableDeclaration' &&
      n.constant &&
      n.visibility !== 'private' &&
      /^uint\d+$/.test(n.typeName?.name ?? ''),
  );
}

/** The shared constant a declaration is set to (`= Constants.X`, possibly cast), if any. */
function sharedName(value) {
  if (value?.nodeType === 'FunctionCall' && value.kind === 'typeConversion') return sharedName(value.arguments[0]);
  if (value?.nodeType === 'MemberAccess') return value.memberName;
  if (value?.nodeType === 'Identifier') return value.name;
  return undefined;
}

export function constantsFile() {
  const jsonPath = path.join(contracts, 'constants.json');
  if (!fs.existsSync(jsonPath)) throw new Error(`${jsonPath} missing: run ${WRITE}`);
  const values = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));

  const shared = unit(SHARED_FILE);
  const sharedDocs = Object.fromEntries(
    declared(SHARED_FILE).map((n) => [n.name, docText({ documentation: shared.commentAbove(n) })]),
  );
  const groups = Object.entries(GROUPS).map(([name, file]) => {
    const contract = file === SHARED_FILE ? 'Constants' : path.basename(file, '.sol');
    const nodes = declared(file, contract);
    const have = values[contract] ?? {};
    const names = nodes.map((n) => n.name);
    const stale = [...names.filter((n) => !(n in have)), ...Object.keys(have).filter((n) => !names.includes(n))];
    if (stale.length)
      throw new Error(`constants.json is out of date for ${contract} (${stale.join(', ')}): run ${WRITE}`);
    return {
      name,
      file,
      contract,
      constants: nodes.map((n) => ({
        name: n.name,
        value: BigInt(have[n.name]),
        doc: docText(n) || sharedDocs[sharedName(n.value)] || '',
      })),
    };
  });

  const constantLines = groups.map(({ name, file, contract, constants }) => {
    const source = file === SHARED_FILE ? 'every contract (types/Constants.sol)' : contract;
    return (
      `/** Constants of ${source} (seconds for durations). */\nexport const ${name} = {\n` +
      constants.map((c) => `  ${c.name}: ${c.value}n,\n`).join('') +
      '} as const;\n'
    );
  });

  // The NatSpec comment above each constant, for the hardcoded-values page; a getter of a shared value takes its doc.
  const constantDocs = Object.fromEntries(
    groups
      .filter(({ file }) => file !== SHARED_FILE)
      .map(({ contract, constants }) => [contract, Object.fromEntries(constants.map((c) => [c.name, c.doc]))]),
  );

  const gas = creationGas();
  return (
    constantLines.join('\n') +
    '\n/** What creating a vault costs in gas, by kind, fitted to the simulator (contracts/gas/creation.json). */\n' +
    `export const creationGas = {\n  vault: ${gas.vault}n,\n  perp: ${gas.perp}n,\n  spot: ${gas.spot}n,\n  hip3: ${gas.hip3}n,\n  dex: ${gas.dex}n,\n  referral: ${gas.referral}n,\n  /** The lists measured: validator perps, spot pairs, HIP-3 perps and their dexes, with a referral code or not. */\n  samples: ${JSON.stringify(gas.samples)},\n} as const;\n` +
    '\n/** The NatSpec comment above each constant, per contract. */\n' +
    `export const constantDocs: Record<string, Record<string, string>> = ${JSON.stringify(constantDocs, null, 2)};\n`
  );
}
