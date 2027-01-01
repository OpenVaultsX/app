import type { Address } from 'viem';
import type { Config } from 'wagmi';
import { readContract, readContracts } from 'wagmi/actions';

import { chain } from '@/lib/config/network';
import { OpenVault, VaultFactory } from '@/lib/contracts';
import { TradingMode } from '@/lib/types/vault';
import { sameAddress } from '@/lib/utils/address';

import type { PendingCreation } from './pendingCreation';

/**
 * The vaults a wallet's creations have made so far, by the moment each was asked for. They are looked up in the
 * factory's list, whichever transaction made them: one sped up in the wallet goes by another hash, and a page that was
 * gone before the wallet answered never heard of any. An API vault is known by the key it was asked to register, a
 * public one by its name; when two creations could have made it, it is the earlier one's: the later request may still
 * be open in the wallet. Throws when the network does not answer.
 */
export async function findMade(
  config: Config,
  { factory, from, asked }: { factory: Address; from: Address; asked: readonly PendingCreation[] },
): Promise<Map<number, Address>> {
  const made = new Map<number, Address>();
  const first = Math.min(...asked.map(({ before }) => before));
  const all = await readContract(config, {
    address: factory,
    abi: VaultFactory.vaults,
    functionName: 'vaults',
    chainId: chain.id,
  });
  const vaults = all.slice(first);
  if (!vaults.length) return made;

  const calls = vaults.map((address) => ({ address, chainId: chain.id }) as const);
  const [names, states] = await Promise.all([
    readContracts(config, {
      contracts: calls.map((call) => ({ ...call, abi: OpenVault.name, functionName: 'name' }) as const),
      allowFailure: false,
    }),
    readContracts(config, {
      contracts: calls.map((call) => ({ ...call, abi: OpenVault.state, functionName: 'state' }) as const),
      allowFailure: false,
    }),
  ]);

  const taken = new Set(asked.map(({ vault }) => vault?.toLowerCase()));
  for (const { at, name, agent, before, vault: known } of asked) {
    if (known) continue;
    const found = vaults.find((vault, i) => {
      const { leader, mode, agent: registered } = states[i];
      if (first + i < before || taken.has(vault.toLowerCase()) || !sameAddress(leader, from)) return false;
      return agent ? sameAddress(registered, agent) : mode === TradingMode.Strict && names[i] === name;
    });
    if (!found) continue;
    taken.add(found.toLowerCase());
    made.set(at, found);
  }
  return made;
}
