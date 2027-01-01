// Copies ABIs from Foundry artifacts and deployment addresses into lib/contracts/generated.
// Run after `forge build` or a deployment: npm run contracts:sync
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const contracts = path.resolve(root, '../contracts');
const outDir = path.join(root, 'lib/contracts/generated');

const artifacts = {
  openVaultAbi: 'OpenVault.sol/OpenVault.json',
  vaultFactoryAbi: 'VaultFactory.sol/VaultFactory.json',
  feeRouterAbi: 'FeeRouter.sol/FeeRouter.json',
  vaultAccountAbi: 'VaultAccount.sol/VaultAccount.json',
  vaultAccountFactoryAbi: 'VaultAccountFactory.sol/VaultAccountFactory.json',
  vaultProfileRegistryAbi: 'VaultProfileRegistry.sol/VaultProfileRegistry.json',
  // Legacy: the earlier platforms' profile stores, read until their profiles are imported into the registry.
  vaultProfilesAbi: 'VaultProfiles.sol/VaultProfiles.json',
  referralRouterAbi: 'ReferralRouter.sol/ReferralRouter.json',
};

// Dev only: the simulated HyperCore used by scripts/devnet.sh (compiled from contracts/script/local).
const optional = { localCoreAbi: 'LocalCore.sol/LocalCore.json' };
for (const [name, file] of Object.entries(optional)) {
  if (fs.existsSync(path.join(contracts, 'out', file))) artifacts[name] = file;
}

const abis = Object.fromEntries(
  Object.entries(artifacts).map(([name, file]) => [
    name,
    JSON.parse(fs.readFileSync(path.join(contracts, 'out', file), 'utf8')).abi,
  ]),
);
const abiLines = Object.entries(abis).map(
  ([name, abi]) => `export const ${name} = ${JSON.stringify(abi, null, 2)} as const;\n`,
);

// The same ABIs one name at a time (fragments.ts): `OpenVault.deposit` is the list of every `deposit` overload, an
// event or error sits under its own name. A call typed against its own entry costs the type checker a fraction of the
// whole ABI. The dev-only simulator has none.
const fragmentLines = Object.entries(artifacts)
  .filter(([name]) => !(name in optional))
  .map(([name, file]) => {
    const byName = {};
    for (const item of abis[name]) {
      if (!['function', 'event', 'error'].includes(item.type)) continue;
      const kind = byName[item.name]?.[0].type;
      if (kind && kind !== item.type) throw new Error(`${file}: ${item.name} names both a ${kind} and an ${item.type}`);
      (byName[item.name] ??= []).push(item);
    }
    const entries = Object.entries(byName).map(
      ([key, items]) => `  ${key}: [\n${items.map((item) => `    ${JSON.stringify(item)},\n`).join('')}  ],\n`,
    );
    return `export const ${path.basename(file, '.json')} = {\n${entries.join('')}} as const;\n`;
  });

const deploymentsDir = path.join(contracts, 'deployments');
const readDeployments = (dir) =>
  fs.existsSync(dir)
    ? fs
        .readdirSync(dir)
        .filter((file) => file.endsWith('.json'))
        .map((file) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')))
        .filter((data) => typeof data.chainId === 'number')
    : [];
const deployments = Object.fromEntries(readDeployments(deploymentsDir).map((data) => [data.chainId, data]));

// Earlier platforms of a chain (deployments/previous/<chainId>-<startBlock>.json, kept there by Deploy.s.sol when it
// replaces <chainId>.json): the site lists their vaults next to the current factory's, newest platform first. Only
// the keys the site reads per factory.
const previous = readDeployments(path.join(deploymentsDir, 'previous'));
for (const current of Object.values(deployments)) {
  const earlier = previous
    .filter((d) => d.chainId === current.chainId && d.factory !== current.factory)
    .sort((a, b) => b.startBlock - a.startBlock)
    .map(({ factory, startBlock, implementation, feeRouter, vaultProfiles }) => ({
      factory,
      startBlock,
      implementation,
      feeRouter,
      ...(vaultProfiles ? { vaultProfiles } : {}),
    }));
  if (earlier.length) current.previous = earlier;
}

// Numeric constants straight from the contract sources, so the site never keeps its own copy of a rule.
const UNITS = { seconds: 1n, minutes: 60n, hours: 3600n, days: 86400n };
const CONSTANT = /^\s*uint\d+ (?:public |internal )?constant ([A-Z0-9_]+) = ([^;]+);/;
// Values shared by every contract and library, declared once at file level; a getter `= Constants.X` reads one.
const SHARED_FILE = 'src/types/Constants.sol';

/** A constant's value: a number with an optional time unit, a shift (`1 << 63`) or a shared constant's name, possibly
 *  cast (`uint32(X)`). Undefined otherwise. */
const valueOf = (raw, shared) => {
  const cast = raw.match(/^u?int\d+\((.+)\)$/);
  if (cast) return valueOf(cast[1].trim(), shared);
  const shift = raw.match(/^(.+?)\s*<<\s*(.+)$/);
  if (shift) {
    const [base, bits] = [valueOf(shift[1].trim(), shared), valueOf(shift[2].trim(), shared)];
    return base === undefined || bits === undefined ? undefined : base << bits;
  }
  const name = raw.match(/^(?:Constants\.)?([A-Z][A-Z0-9_]*)$/)?.[1];
  if (name) return shared[name];
  const [number, unit] = raw.replaceAll('_', '').split(/\s+/);
  const [mantissa, exponent = '0'] = number.split('e');
  if (!/^\d+$/.test(mantissa) || !/^\d+$/.test(exponent)) return undefined;
  return BigInt(mantissa) * 10n ** BigInt(exponent) * (UNITS[unit] ?? 1n);
};

/** Each constant of a file with the NatSpec lines (/// …) right above it, and its value when it is a number. */
const constantsOf = (file, shared = {}) => {
  const lines = fs.readFileSync(path.join(contracts, file), 'utf8').split('\n');
  return lines.flatMap((line, i) => {
    const [, name, raw] = line.match(CONSTANT) ?? [];
    if (!name) return [];
    let start = i;
    while (start > 0 && /^\s*\/\/\//.test(lines[start - 1])) start--;
    const doc = lines
      .slice(start, i)
      .map((l) => l.replace(/^\s*\/\/\/\s?/, '').replace(/^@(dev|notice)\s+/, ''))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    return [{ name, value: valueOf(raw.trim(), shared), doc }];
  });
};

const shared = constantsOf(SHARED_FILE);
const sharedValues = Object.fromEntries(shared.map((c) => [c.name, c.value]));
const sharedDocs = Object.fromEntries(shared.map((c) => [c.name, c.doc]));

const groups = Object.entries({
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
}).map(([name, file]) => ({
  name,
  file,
  contract: path.basename(file, '.sol'),
  constants: file === SHARED_FILE ? shared : constantsOf(file, sharedValues),
}));

const constantLines = groups.map(({ name, file, contract, constants }) => {
  const source = file === SHARED_FILE ? 'every contract (types/Constants.sol)' : contract;
  return (
    `/** Constants of ${source} (seconds for durations). */\nexport const ${name} = {\n` +
    constants
      .filter((c) => c.value !== undefined)
      .map((c) => `  ${c.name}: ${c.value}n,\n`)
      .join('') +
    '} as const;\n'
  );
});

// The NatSpec comment above each constant, for the hardcoded-values page; a getter of a shared value takes its doc.
const constantDocs = Object.fromEntries(
  groups
    .filter(({ file }) => file !== SHARED_FILE)
    .map(({ contract, constants }) => [
      contract,
      Object.fromEntries(constants.map((c) => [c.name, c.doc || sharedDocs[c.name] || ''])),
    ]),
);

// What creating a vault costs in gas, by kind, fitted to the simulator's samples (contracts/test/gas/CreateGas.t.sol writes
// contracts/gas/creation.json): least squares over the lists without a referral code for the vault and each market
// kind, the code's cost as the largest residual of the lists with one (the first creation with a code also writes the
// leader's referral binding), then the vault raised so the model sits over every sample.
const gasPath = path.join(contracts, 'gas/creation.json');
if (!fs.existsSync(gasPath))
  throw new Error(`${gasPath} missing: run forge test --match-path test/gas/CreateGas.t.sol`);
const gasFile = JSON.parse(fs.readFileSync(gasPath, 'utf8'));
const samples = gasFile.sampleGas.map((gas, i) => ({
  perps: gasFile.samplePerps[i],
  spots: gasFile.sampleSpots[i],
  hip3: gasFile.sampleHip3[i],
  dexes: gasFile.sampleHip3[i] ? gasFile.sampleDexes[i] : 0,
  referral: gasFile.sampleReferral[i],
  gas,
}));
/** Solves A x = b for square A by Gaussian elimination with partial pivoting. */
const solve = (A, b) => {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
};
const KINDS = ['perps', 'spots', 'hip3', 'dexes'];
const rows = samples.filter((s) => !s.referral).map((s) => [1, ...KINDS.map((k) => s[k])]);
const normal = rows[0].map((_, i) => rows[0].map((_, j) => rows.reduce((sum, r) => sum + r[i] * r[j], 0)));
const rhs = rows[0].map((_, i) =>
  rows.reduce((sum, r, k) => sum + r[i] * samples.filter((s) => !s.referral)[k].gas, 0),
);
const [vault0, perp, spot, hip3, dex] = solve(normal, rhs).map((v) => Math.ceil(v));
const without = (s) => vault0 + perp * s.perps + spot * s.spots + hip3 * s.hip3 + dex * s.dexes;
const referral = Math.max(0, ...samples.filter((s) => s.referral).map((s) => s.gas - without(s)));
const vault = vault0 + Math.max(0, ...samples.map((s) => s.gas - without(s) - (s.referral ? referral : 0)));
const creationGas = { vault, perp, spot, hip3, dex, referral, samples };

// The golden vectors of VaultMath (contracts/test/vectors/VaultMathVectors.t.sol writes contracts/vectors/vault-math.json):
// lib/vaults/math.vectors.test.ts checks the site's mirror (lib/vaults/math.ts) against every case.
const vectorsPath = path.join(contracts, 'vectors/vault-math.json');
if (!fs.existsSync(vectorsPath))
  throw new Error(`${vectorsPath} missing: run forge test --match-path test/vectors/VaultMathVectors.t.sol`);
const vectors = fs.readFileSync(vectorsPath, 'utf8');

const header = '// Generated by scripts/sync-contracts.mjs — do not edit.\n\n';
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'vault-math-vectors.json'), vectors);
// The payment and minimum-share vectors (test/vectors/PaymentVectors.t.sol, CapVectors.t.sol): checked by
// lib/vaults/payment.vectors.test.ts and caps.vectors.test.ts.
for (const name of ['vault-payments', 'vault-caps']) {
  const from = path.join(contracts, `vectors/${name}.json`);
  if (!fs.existsSync(from)) throw new Error(`${from} missing: run forge test --match-path 'test/vectors/*.t.sol'`);
  fs.copyFileSync(from, path.join(outDir, `${name}.json`));
}
fs.writeFileSync(path.join(outDir, 'abis.ts'), header + abiLines.join('\n'));
fs.writeFileSync(path.join(outDir, 'fragments.ts'), header + fragmentLines.join('\n'));
fs.writeFileSync(
  path.join(outDir, 'constants.ts'),
  header +
    constantLines.join('\n') +
    '\n/** What creating a vault costs in gas, by kind, fitted to the simulator (contracts/gas/creation.json). */\n' +
    `export const creationGas = {\n  vault: ${creationGas.vault}n,\n  perp: ${creationGas.perp}n,\n  spot: ${creationGas.spot}n,\n  hip3: ${creationGas.hip3}n,\n  dex: ${creationGas.dex}n,\n  referral: ${creationGas.referral}n,\n  /** The lists measured: validator perps, spot pairs, HIP-3 perps and their dexes, with a referral code or not. */\n  samples: ${JSON.stringify(creationGas.samples)},\n} as const;\n` +
    '\n/** The NatSpec comment above each constant, per contract. */\n' +
    `export const constantDocs: Record<string, Record<string, string>> = ${JSON.stringify(constantDocs, null, 2)};\n`,
);
fs.writeFileSync(
  path.join(outDir, 'deployments.ts'),
  header +
    "import type { Address } from 'viem';\n\n" +
    '/** An earlier platform of the same chain whose vaults the site keeps listing (deployments/previous). `vaultProfiles` is its\n' +
    ' *  legacy profile store, read for a vault that has nothing in the registry yet (lib/hooks/useVaultProfile). */\n' +
    'export type PreviousDeployment = { factory: Address; startBlock: number; implementation: Address; feeRouter: Address; vaultProfiles?: Address };\n\n' +
    "/** The current platform. `profileRegistry` holds the profiles of every factory's vaults; `vaultProfiles` is only set on a\n" +
    ' *  deployment from before the registry (its profiles are imported, then it is read no more). */\n' +
    'export type Deployment = { chainId: number; startBlock: number; factory: Address; feeRouter: Address; implementation: Address; accountFactory?: Address; profileRegistry?: Address; vaultProfiles?: Address; referralRouter?: Address; previous?: PreviousDeployment[]; localCore?: Address; localMarkets?: string[]; localSpots?: number[] };\n\n' +
    `export const deployments: Record<number, Deployment> = ${JSON.stringify(deployments, null, 2)};\n`,
);
console.log(
  `Synced ${Object.keys(artifacts).length} ABIs, ${Object.keys(deployments).length} deployments and ${JSON.parse(vectors).length} math vectors.`,
);
