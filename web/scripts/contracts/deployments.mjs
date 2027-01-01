// deployments.ts: the addresses of contracts/deployments/<chainId>.json, with the chain's earlier platforms.
import fs from 'node:fs';
import path from 'node:path';

import { contracts } from './compiler.mjs';

const dir = path.join(contracts, 'deployments');

const read = (folder) =>
  fs.existsSync(folder)
    ? fs
        .readdirSync(folder)
        .filter((file) => file.endsWith('.json'))
        .map((file) => JSON.parse(fs.readFileSync(path.join(folder, file), 'utf8')))
        .filter((data) => typeof data.chainId === 'number')
    : [];

/** The current deployment of each chain by chain id. */
export function deployments() {
  const current = Object.fromEntries(read(dir).map((data) => [data.chainId, data]));
  // Earlier platforms of a chain (deployments/previous/<chainId>-<startBlock>.json, kept there by Deploy.s.sol when it
  // replaces <chainId>.json): the site lists their vaults next to the current factory's, newest platform first. Only
  // the keys the site reads per factory.
  const previous = read(path.join(dir, 'previous'));
  for (const deployment of Object.values(current)) {
    const earlier = previous
      .filter((d) => d.chainId === deployment.chainId && d.factory !== deployment.factory)
      .sort((a, b) => b.startBlock - a.startBlock)
      .map(({ factory, startBlock, implementation, feeRouter, vaultProfiles }) => ({
        factory,
        startBlock,
        implementation,
        feeRouter,
        ...(vaultProfiles ? { vaultProfiles } : {}),
      }));
    if (earlier.length) deployment.previous = earlier;
  }
  return current;
}

export const deploymentsFile = (data) =>
  "import type { Address } from 'viem';\n\n" +
  '/** An earlier platform of the same chain whose vaults the site keeps listing (deployments/previous). `vaultProfiles` is its\n' +
  ' *  legacy profile store, read for a vault that has nothing in the registry yet (lib/hooks/useVaultProfile). */\n' +
  'export type PreviousDeployment = { factory: Address; startBlock: number; implementation: Address; feeRouter: Address; vaultProfiles?: Address };\n\n' +
  "/** The current platform. `profileRegistry` holds the profiles of every factory's vaults; `vaultProfiles` is only set on a\n" +
  ' *  deployment from before the registry (its profiles are imported, then it is read no more). */\n' +
  'export type Deployment = { chainId: number; startBlock: number; factory: Address; feeRouter: Address; implementation: Address; accountFactory?: Address; profileRegistry?: Address; vaultProfiles?: Address; referralRouter?: Address; previous?: PreviousDeployment[] };\n\n' +
  `export const deployments: Record<number, Deployment> = ${JSON.stringify(data, null, 2)};\n`;
