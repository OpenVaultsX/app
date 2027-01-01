// abis.ts (each contract's whole ABI) and fragments.ts (the same ABIs one name at a time), from the artifacts.
import path from 'node:path';

import { artifact } from './compiler.mjs';

export const ARTIFACTS = {
  openVaultAbi: 'src/OpenVault.sol:OpenVault',
  vaultFactoryAbi: 'src/VaultFactory.sol:VaultFactory',
  feeRouterAbi: 'src/FeeRouter.sol:FeeRouter',
  vaultAccountAbi: 'src/VaultAccount.sol:VaultAccount',
  vaultAccountFactoryAbi: 'src/VaultAccountFactory.sol:VaultAccountFactory',
  vaultProfileRegistryAbi: 'src/VaultProfileRegistry.sol:VaultProfileRegistry',
  // Legacy: the earlier platforms' profile stores, read until their profiles are imported into the registry.
  vaultProfilesAbi: 'src/VaultProfiles.sol:VaultProfiles',
  referralRouterAbi: 'src/ReferralRouter.sol:ReferralRouter',
};

/** The two files' contents. */
export function abiFiles() {
  const abis = Object.entries(ARTIFACTS).map(([name, id]) => {
    const [file, contract] = id.split(':');
    return { name, file, contract, abi: artifact(file, contract).abi };
  });

  const abiLines = abis.map(({ name, abi }) => `export const ${name} = ${JSON.stringify(abi, null, 2)} as const;\n`);

  // `OpenVault.deposit` is the list of every `deposit` overload, an event or error sits under its own name. A call
  // typed against its own entry costs the type checker a fraction of the whole ABI.
  const fragmentLines = abis.map(({ file, contract, abi }) => {
    const byName = {};
    for (const item of abi) {
      if (!['function', 'event', 'error'].includes(item.type)) continue;
      const kind = byName[item.name]?.[0].type;
      if (kind && kind !== item.type) {
        throw new Error(
          `${path.basename(file)}/${contract}.json: ${item.name} names both a ${kind} and an ${item.type}`,
        );
      }
      (byName[item.name] ??= []).push(item);
    }
    const entries = Object.entries(byName).map(
      ([key, items]) => `  ${key}: [\n${items.map((item) => `    ${JSON.stringify(item)},\n`).join('')}  ],\n`,
    );
    return `export const ${contract} = {\n${entries.join('')}} as const;\n`;
  });

  return { abis: abiLines.join('\n'), fragments: fragmentLines.join('\n') };
}
