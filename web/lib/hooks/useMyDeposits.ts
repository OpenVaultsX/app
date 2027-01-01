'use client';

import { useQuery } from '@tanstack/react-query';
import { zeroAddress, type Address } from 'viem';
import { useAccount, useConfig } from 'wagmi';
import { getPublicClient, readContract, readContracts } from 'wagmi/actions';

import { chain, deployment } from '@/lib/config/network';
import { OpenVault, VaultAccount, VaultAccountFactory } from '@/lib/contracts';
import { usdcToNumber } from '@/lib/utils/format';
import { sharesValue } from '@/lib/vaults/math';

/** USD (6 decimals → number) the connected wallet holds in each vault, ours or Hyperliquid's through its account. */
export type MyDeposits = Map<string, number>;

/**
 * USDC the wallet's personal VaultAccount holds outside any vault: free on its HyperCore account (`onCore`: a deposit
 * HyperCore turned back, or a withdrawal not sent on yet) or waiting on HyperEVM to be claimed. The same for every
 * target, so read once. `pending`: the first deposit waits to be put into `pendingTarget` (by design, not stuck).
 * `target`: a vault the account entered, whose page carries the way back to the wallet (collect, then claim).
 */
export type WrapperFree = { account: Address; usd: number; pending: boolean; target: Address | null };

export type MyMoney = { byVault: MyDeposits; wrapper: WrapperFree | null };

/**
 * Where the connected wallet has money: shares of our vaults (at the live share price) and, through its personal
 * VaultAccount, Hyperliquid vaults it invested in (equity, plus anything waiting to be claimed), plus what that account
 * holds outside any vault (`wrapper`). Keys are lowercase vault addresses.
 */
export function useMyDeposits(ourVaults: readonly Address[]) {
  const config = useConfig();
  const { address: user } = useAccount();

  return useQuery({
    queryKey: ['my-deposits', user, ourVaults.join(',')],
    enabled: Boolean(user),
    refetchInterval: 15_000,
    queryFn: async (): Promise<MyMoney> => {
      const me = user as Address;
      const mine: MyDeposits = new Map();

      if (ourVaults.length) {
        const reads = await readContracts(config, {
          allowFailure: true,
          contracts: ourVaults.flatMap((vault) => [
            {
              address: vault,
              abi: OpenVault.balanceOf,
              functionName: 'balanceOf',
              args: [me],
              chainId: chain.id,
            } as const,
            { address: vault, abi: OpenVault.sharePrice, functionName: 'sharePrice', chainId: chain.id } as const,
          ]),
        });
        ourVaults.forEach((vault, i) => {
          const shares = reads[2 * i]?.result as bigint | undefined;
          const price = reads[2 * i + 1]?.result as bigint | undefined;
          if (shares && price) mine.set(vault.toLowerCase(), usdcToNumber(sharesValue(shares, price)));
        });
      }

      const factory = deployment?.accountFactory;
      if (!factory) return { byVault: mine, wrapper: null };
      const account = await readContract(config, {
        address: factory,
        abi: VaultAccountFactory.accountOf,
        functionName: 'accountOf',
        args: [me],
        chainId: chain.id,
      });
      if (account === zeroAddress) return { byVault: mine, wrapper: null };

      const client = getPublicClient(config, { chainId: chain.id });
      const invested = await client!.getContractEvents({
        address: account,
        abi: VaultAccount.Invested,
        eventName: 'Invested',
        fromBlock: 0n,
      });
      const pending = await readContract(config, {
        address: account,
        abi: VaultAccount.pendingTarget,
        functionName: 'pendingTarget',
        chainId: chain.id,
      });
      const targets = [...new Set(invested.map((log) => (log.args.target as Address).toLowerCase()))] as Address[];
      // The pending first deposit's target counts too: its page is where the money is put in or brought back.
      if (pending !== zeroAddress && !targets.includes(pending.toLowerCase() as Address))
        targets.push(pending.toLowerCase() as Address);
      const positions = await readContracts(config, {
        allowFailure: true,
        contracts: targets.map(
          (target) =>
            ({
              address: account,
              abi: VaultAccount.position,
              functionName: 'position',
              args: [target],
              chainId: chain.id,
            }) as const,
        ),
      });
      let wrapper: WrapperFree | null = null;
      targets.forEach((target, i) => {
        const result = positions[i]?.result as readonly [bigint, bigint, bigint, bigint] | undefined;
        if (!result) return;
        // Out of a vault but not yet sent on (`collect`) or paid (`claim`) still counts, so the vault page stays listed.
        const [equity, , onCore, claimable] = result;
        const usd = usdcToNumber(equity + onCore + claimable);
        if (usd > 0) mine.set(target, usd);
        // `onCore` and `claimable` are the account's, not the target's: one reading is the whole figure.
        if (!wrapper)
          wrapper = { account, usd: usdcToNumber(onCore + claimable), pending: pending !== zeroAddress, target };
      });
      return { byVault: mine, wrapper };
    },
  });
}
