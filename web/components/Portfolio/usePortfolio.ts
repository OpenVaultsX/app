'use client';

import { useRef, useState, type MouseEvent } from 'react';
import { zeroAddress, type Address } from 'viem';
import { useAccount, useReadContract, useReadContracts } from 'wagmi';

import { useSyncReport } from '@/components/SyncStatus/useSyncStatus';
import { OpenVault } from '@/lib/contracts';
import { useNow } from '@/lib/hooks/useNow';
import { useWithdrawnVaults } from '@/lib/hooks/useStored';
import { useVaultStats, type Holding } from '@/lib/hooks/useVaultStats';
import { useWithdrawFlow } from '@/lib/hooks/useWithdrawFlow';
import { sameAddress } from '@/lib/utils/address';
import { ledBy } from '@/lib/vaults/discover';
import type { VaultStats } from '@/lib/vaults/stats';

/** A lockup still running at `now`: the seconds left and the share of it served; null once it is over. */
export type Lock = { left: number; served: number };

export function lockAt(until: number, now: number, length: number): Lock | null {
  return until > now ? { left: until - now, served: length ? Math.max(0, 1 - (until - now) / length) : 0 } : null;
}

/** The portfolio's figures: its value, the result over what was put in (gross, the one definition every page uses,
 *  lib/math/depositors: a wallet that put 1 000 in and took 900 out is not up 50 % on the 100 left), and what can be
 *  withdrawn now (our vaults out of their lockup). */
export function portfolioTotals(rows: readonly Holding[], locked: (vault: VaultStats) => boolean) {
  const total = rows.reduce((sum, r) => sum + r.value, 0);
  const known = rows.filter((r) => r.result);
  return {
    total,
    known: known.length,
    putIn: known.reduce((sum, r) => sum + (r.result?.putIn ?? 0), 0),
    earned: known.reduce((sum, r) => sum + (r.result?.earned ?? 0), 0),
    withdrawable: rows
      .filter((r) => r.vault.mode !== 'hyperliquid' && !locked(r.vault))
      .reduce((s, r) => s + r.value, 0),
  };
}

/**
 * The wallet's money: its holdings with their lockups, the vaults it leads, the vaults whose withdrawals may still be
 * in progress, USDC left outside any vault, and the withdraw dialog.
 */
export function usePortfolio() {
  const { address } = useAccount();
  const { holdings, stats, wrapper, isLoading, sync } = useVaultStats();
  useSyncReport(sync);
  // The wallet's holdings are a HyperEVM read (shares, deposits through the account): until it answered once the
  // figures are placeholders, not an empty portfolio.
  const ready = sync.hyperevm?.answered !== false;
  const now = useNow(10_000);
  const dialog = useRef<HTMLDialogElement>(null);
  const [withdrawing, setWithdrawing] = useState<Address | null>(null);
  const user = address ?? zeroAddress;
  const rows = address ? holdings(address) : [];
  const ours = rows.filter((r) => r.vault.mode !== 'hyperliquid');
  const locks = useReadContracts({
    contracts: ours.map(
      (r) =>
        ({ address: r.vault.address, abi: OpenVault.lockedUntil, functionName: 'lockedUntil', args: [user] }) as const,
    ),
    query: { enabled: Boolean(address) && ours.length > 0, refetchInterval: 30_000 },
  });
  const led = ledBy(stats, address);
  // Vaults the wallet withdrew from on this site: once the shares are gone they leave the holdings, while the
  // withdrawal may still wait for its USDC.
  const [withdrawn] = useWithdrawnVaults();
  const remembered = (address ? withdrawn[address.toLowerCase()] : undefined) ?? [];

  const lockOf = (vault: VaultStats) => {
    const i = ours.findIndex((r) => r.vault.address === vault.address);
    if (i < 0) return null;
    return lockAt(Number(locks.data?.[i]?.result ?? 0n), now, vault.lockupSeconds ?? 0);
  };
  // USDC the personal account holds outside any vault (a deposit Hyperliquid turned back, a withdrawal not sent on):
  // said plainly, with the way to the page that brings it back. A first deposit waiting to be put in is not this.
  const free = wrapper && wrapper.usd > 0 && !wrapper.pending ? wrapper : null;

  return {
    address,
    ready,
    isLoading,
    rows,
    led,
    /** Every vault whose withdrawals may still be in progress: held, led, or withdrawn from on this site. */
    inProgress: [...ours.map((r) => r.vault.address), ...led.map((v) => v.address), ...(remembered as Address[])],
    lockOf,
    ...portfolioTotals(rows, (vault) => Boolean(lockOf(vault))),
    free,
    freeTarget: free?.target ? stats.find((v) => sameAddress(v.address, free.target!)) : undefined,
    dialog,
    withdrawing,
    withdraw: (vault: Address) => {
      setWithdrawing(vault);
      dialog.current?.showModal();
    },
    closeDialog: () => dialog.current?.close(),
    /** A click on the backdrop closes the dialog. */
    backdrop: (event: MouseEvent<HTMLDialogElement>) => {
      if (event.target === dialog.current) dialog.current?.close();
    },
    closed: () => setWithdrawing(null),
  };
}

/** One vault's withdrawals of `user`, with the vault's name. */
export function useVaultWithdrawals(vault: Address, user: Address) {
  const state = useReadContract({ address: vault, abi: OpenVault.state, functionName: 'state' });
  const name = useReadContract({ address: vault, abi: OpenVault.name, functionName: 'name' });
  const flow = useWithdrawFlow(vault, state.data?.nextWithdrawalId, user);
  return { name: name.data, flow };
}
