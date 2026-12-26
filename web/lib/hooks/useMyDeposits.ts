'use client';

import { useQuery } from '@tanstack/react-query';
import type { Address } from 'viem';
import { useAccount, useConfig } from 'wagmi';
import { getPublicClient, readContract, readContracts } from 'wagmi/actions';

import { chain, deployment } from '@/lib/config/network';
import { openVaultAbi, vaultAccountAbi, vaultAccountFactoryAbi } from '@/lib/contracts';
import { usdcToNumber } from '@/lib/utils/format';
import { sharesValue } from '@/lib/vaults/math';

/** USD (6 decimals → number) the connected wallet holds in each vault, ours or Hyperliquid's through its account. */
export type MyDeposits = Map<string, number>;

/**
 * Where the connected wallet has money: shares of our vaults (at the live share price) and, through its personal
 * VaultAccount, Hyperliquid vaults it invested in (equity, plus anything waiting to be claimed). Keys are lowercase
 * vault addresses.
 */
export function useMyDeposits(ourVaults: readonly Address[]) {
  const config = useConfig();
  const { address: user } = useAccount();

  return useQuery({
    queryKey: ['my-deposits', user, ourVaults.join(',')],
    enabled: Boolean(user),
    refetchInterval: 15_000,
    queryFn: async (): Promise<MyDeposits> => {
      const me = user as Address;
      const mine: MyDeposits = new Map();

      if (ourVaults.length) {
        const reads = await readContracts(config, {
          allowFailure: true,
          contracts: ourVaults.flatMap((vault) => [
            { address: vault, abi: openVaultAbi, functionName: 'balanceOf', args: [me], chainId: chain.id } as const,
            { address: vault, abi: openVaultAbi, functionName: 'sharePrice', chainId: chain.id } as const,
          ]),
        });
        ourVaults.forEach((vault, i) => {
          const shares = reads[2 * i]?.result as bigint | undefined;
          const price = reads[2 * i + 1]?.result as bigint | undefined;
          if (shares && price) mine.set(vault.toLowerCase(), usdcToNumber(sharesValue(shares, price)));
        });
      }

      const factory = deployment?.accountFactory;
      if (!factory) return mine;
      const account = await readContract(config, {
        address: factory,
        abi: vaultAccountFactoryAbi,
        functionName: 'accountOf',
        args: [me],
        chainId: chain.id,
      });
      if (/^0x0+$/.test(account)) return mine;

      const client = getPublicClient(config, { chainId: chain.id });
      const invested = await client!.getContractEvents({
        address: account,
        abi: vaultAccountAbi,
        eventName: 'Invested',
        fromBlock: 0n,
      });
      const targets = [...new Set(invested.map((log) => (log.args.target as Address).toLowerCase()))] as Address[];
      const positions = await readContracts(config, {
        allowFailure: true,
        contracts: targets.map(
          (target) =>
            ({
              address: account,
              abi: vaultAccountAbi,
              functionName: 'position',
              args: [target],
              chainId: chain.id,
            }) as const,
        ),
      });
      targets.forEach((target, i) => {
        const result = positions[i]?.result as readonly [bigint, bigint, bigint, bigint] | undefined;
        if (!result) return;
        // Out of a vault but not yet sent on (`collect`) or paid (`claim`) still counts, so the vault page stays listed.
        const [equity, , onCore, claimable] = result;
        const usd = usdcToNumber(equity + onCore + claimable);
        if (usd > 0) mine.set(target, usd);
      });
      return mine;
    },
  });
}
