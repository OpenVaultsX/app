'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { formatUnits, zeroAddress, type TransactionReceipt } from 'viem';
import { useReadContract } from 'wagmi';

import { AGENT_WITHDRAW_MARKETS, WITHDRAW_SLIPPAGE_BPS } from '@/lib/config/constants';
import { OpenVault } from '@/lib/contracts';
import { useCloseBase } from '@/lib/hooks/useCloseBase';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { useMarkets } from '@/lib/hooks/useMarkets';
import { useNow } from '@/lib/hooks/useNow';
import { usePlatformTunables } from '@/lib/hooks/usePlatformTunables';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import { useWithdrawPreview } from '@/lib/hooks/useWithdrawPreview';
import { TradingMode } from '@/lib/types/vault';
import { formatShares, formatUsd, parseAmount, USDC_DECIMALS } from '@/lib/utils/format';
import { sameAddress } from '@/lib/utils/address';
import { withdrawalFeeBps } from '@/lib/vaults/contract';
import { BPS, leaderWithdrawCap, PRICE_SCALE, sharesValue } from '@/lib/vaults/math';
import { closeMarketsFor, withdrawQuoteFor } from '@/lib/vaults/quotes';

import type { SideProps } from './side';

export type WithdrawSideArgs = SideProps & {
  onMade: (receipt: TransactionReceipt) => void;
};

/** The withdraw side's reads, the amount as shares, the exact preview and its quote, and the withdrawal itself. */
export function useWithdrawSide({ vault, details, position, user, price, onMade }: WithdrawSideArgs) {
  const t = useTranslations('Ticket');
  const actions = useVaultActions(vault);
  const core = useCoreAccount(vault);
  const marketList = useMarkets();
  const tunables = usePlatformTunables(details.factory ?? undefined);
  const now = useNow(1_000);
  const [amount, setAmount] = useState('');
  const [all, setAll] = useState(false);
  const holder = user ?? zeroAddress;
  const locked = useReadContract({
    address: vault,
    abi: OpenVault.lockedUntil,
    functionName: 'lockedUntil',
    args: [holder],
    query: { enabled: Boolean(user), refetchInterval: 15_000 },
  });
  const held = useReadContract({
    address: vault,
    abi: OpenVault.unclaimed,
    functionName: 'unclaimed',
    args: [holder],
    query: { enabled: Boolean(user), refetchInterval: 15_000 },
  });
  const { state } = details;
  const strict = state.mode === TradingMode.Strict;
  // The shares a new withdrawal may take: the balance less what waits in the queue already.
  const free = (position?.shares ?? 0n) - (position?.locked ?? 0n);
  const shares = free > 0n ? free : 0n;
  // USD typed in, as shares at the leaver's price; "All" takes every free share exactly.
  const typedUsd = parseAmount(amount, USDC_DECIMALS);
  const wanted = all ? shares : price > 0n ? (typedUsd * PRICE_SCALE) / price : 0n;
  const [typed, setTyped] = useState(0n);
  useEffect(() => {
    const id = setTimeout(() => setTyped(wanted), 350);
    return () => clearTimeout(id);
  }, [wanted]);
  // An API vault's closing rounds reduce the perp markets with positions, the largest first, at most
  // AGENT_WITHDRAW_MARKETS of them.
  const closing = strict ? null : closeMarketsFor(core.data, marketList.data ?? [], AGENT_WITHDRAW_MARKETS);
  const markets = closing?.markets ?? [];
  const preview = useWithdrawPreview(vault, user, typed, markets, state.nextWithdrawalId);
  const notional = useCloseBase(vault);

  const lockedUntil = Number(locked.data ?? 0n);
  const isLeader = sameAddress(user, state.leader);
  const leaderCap = isLeader
    ? leaderWithdrawCap({
        leaderShares: shares,
        supply: state.totalSupply,
        minShareBps: details.minLeaderShareBps,
        stopped: state.emergency,
        leaderLocked: position?.locked ?? 0n,
        lockedShares: state.lockedShares,
      })
    : null;
  const value = sharesValue(shares, price);
  const exact = typed === wanted && wanted > 0n ? (preview.data ?? null) : null;
  const quote = withdrawQuoteFor({
    shares: wanted,
    price,
    entryPrice: position?.entryPrice ?? 0n,
    isLeader,
    details,
    notional,
    takerFeeBps: tunables?.takerFeeBps,
    // The round fee once a closing round goes out for the request: the simulated call shows whether its own does.
    roundOut: exact?.ok ? exact.round : false,
  });
  // The simulated call's own payment when it pays the whole request at once; the estimate at today's price otherwise.
  const assets = exact?.ok && exact.paidNow ? exact.assets : quote.assets;
  const closeFee = exact?.ok && exact.paidNow ? exact.fee : quote.closeFee;
  // OpenVaultQueue._quoteRequest: below the minimum at the exit price, unless it takes every free share.
  const worth = sharesValue(wanted, price);
  const belowMin = tunables && !all && wanted !== shares && worth > 0n && worth < tunables.minWithdrawal;
  const error =
    wanted > shares
      ? t('wd.tooMuch', { value: formatUsd(value) })
      : leaderCap !== null && wanted > leaderCap
        ? t('wd.leaderCap', { pct: details.minLeaderShareBps / 100, max: formatShares(leaderCap) })
        : belowMin
          ? t('wd.belowMin', { min: formatUsd(tunables.minWithdrawal) })
          : exact && !exact.ok
            ? t.has(`wd.errors.${exact.error}`)
              ? t(`wd.errors.${exact.error}`)
              : t('wd.errors.unknown')
            : null;
  const lockup = details.lockupSeconds || 1;
  const served = Math.max(0, Math.min(1, 1 - (lockedUntil - now) / lockup));

  const submit = async () => {
    if (wanted === 0n) return;
    // Below this (a move since the quote) the withdrawal reverts and the shares stay.
    const minAssets = (assets * (BPS - WITHDRAW_SLIPPAGE_BPS)) / BPS;
    const receipt = await actions.withdraw(wanted, minAssets, markets);
    if (receipt) {
      onMade(receipt);
      setAmount('');
      setAll(false);
    }
  };

  // What the side shows: a word in place of the form until there is something to withdraw, the lock while it runs.
  const screen = !user
    ? 'connect'
    : state.emergency
      ? 'stopped'
      : !position
        ? 'reading'
        : shares === 0n
          ? 'none'
          : lockedUntil > now
            ? 'locked'
            : 'form';

  return {
    screen,
    now,
    lockedUntil,
    served,
    held: held.data ?? 0n,
    claimHeld: () => (user ? actions.claimHeld(user) : undefined),
    amount,
    all,
    setAmount: (text: string) => {
      setAll(false);
      setAmount(text.replace(/[^0-9.]/g, ''));
    },
    quick: (pct: number) => {
      setAll(pct === 100);
      setAmount(formatUnits((value * BigInt(pct)) / 100n, USDC_DECIMALS));
    },
    value,
    wanted,
    quote,
    assets,
    closeFee,
    /** The vault's withdrawal fee to the platform, bps; null when it has none (no row). */
    withdrawalFee: withdrawalFeeBps(details),
    error,
    closing,
    // Until the platform's fees and each market's band are read the quote, and so minAssets, would be off.
    canSubmit: !(wanted === 0n || Boolean(error) || !tunables || typed !== wanted),
    submit,
    pending: actions.pending,
    actionError: actions.error,
  };
}
