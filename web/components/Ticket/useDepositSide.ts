'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { formatUnits, zeroAddress } from 'viem';
import { useReadContract } from 'wagmi';

import { DEPOSIT_PRICE_ROOM_BPS } from '@/lib/config/constants';
import { OpenVault } from '@/lib/contracts';
import { useNow } from '@/lib/hooks/useNow';
import { usePlatformTunables } from '@/lib/hooks/usePlatformTunables';
import { useStoredReferralCode } from '@/lib/hooks/useReferralCode';
import { useCodeOwner, useReferralAccount } from '@/lib/hooks/useReferrals';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import { txFlow } from '@/lib/txStatus';
import { referralKey } from '@/lib/referrals/code';
import { formatDay, formatUsd, parseAmount, USDC_DECIMALS } from '@/lib/utils/format';
import { sameAddress } from '@/lib/utils/address';
import { BPS, depositQuote, MIN_USEFUL_DEPOSIT } from '@/lib/vaults/math';
import { depositCapFor } from '@/lib/vaults/quotes';

import type { SideProps } from './side';

/** The deposit side's reads, the amount and its quote, the referral code it carries, and the deposit itself. */
export function useDepositSide({ vault, details, position, user, price }: SideProps) {
  const t = useTranslations('Ticket');
  const actions = useVaultActions(vault);
  const [amount, setAmount] = useState('');
  const { state } = details;
  const leaderShares = useReadContract({
    address: vault,
    abi: OpenVault.balanceOf,
    functionName: 'balanceOf',
    args: [state.leader],
    query: { refetchInterval: 15_000 },
  });
  // The leader's shares in the withdrawal queue: the minimum share counts them as gone (_requireLeaderShare), so
  // the cap does too (a vault of an earlier implementation keeps none: 0).
  const leaderLocked = useReadContract({
    address: vault,
    abi: OpenVault.locked,
    functionName: 'locked',
    args: [state.leader],
    query: { refetchInterval: 15_000 },
  });
  const now = useNow(60_000);
  const tunables = usePlatformTunables(details.factory ?? undefined);
  // The referral code the visitor arrived with goes with their first deposit (it sets their referrer for every
  // vault); once they have a referrer the deposit carries no code.
  const referral = useReferralAccount(user === zeroAddress ? undefined : user);
  const [storedCode, setStoredCode] = useStoredReferralCode();
  const codeOwner = useCodeOwner(storedCode);
  // A vault of an earlier factory has no deposit with a code: none is sent to it and none asked for.
  const referrals = details.features.referralCodes;
  const sendCode = referrals && !referral.referrer && codeOwner.owner !== null ? referralKey(storedCode) : undefined;

  const value = parseAmount(amount, USDC_DECIMALS);
  const isLeader = sameAddress(user, state.leader);
  const cap =
    leaderShares.data === undefined
      ? null
      : depositCapFor(details, leaderShares.data, isLeader, leaderLocked.data, price || undefined);
  const closed = cap !== null && cap < MIN_USEFUL_DEPOSIT;
  const balance = position?.usdcBalance ?? 0n;
  const max = cap !== null && cap < balance ? cap : balance;
  // A referred depositor pays no platform fee until the router's discount window ends (the vault reads it live).
  const discounted = referrals && referral.discountUntil > now;
  const quote = depositQuote({
    assets: value,
    price,
    supply: state.totalSupply,
    entryFeeBps: details.entryFeeBps,
    platformEntryFeePpm: discounted ? 0 : details.platformEntryFeePpm,
  });
  const needsApproval = position ? value > position.usdcAllowance : true;
  // The platform's minimum applies to deposits as to withdrawals (VaultFactory.tunables().minWithdrawal).
  const belowMin = tunables !== undefined && value > 0n && value < tunables.minWithdrawal;
  const error = closed
    ? t('dep.closed', { pct: details.minLeaderShareBps / 100 })
    : cap !== null && value > cap && value <= balance
      ? t('dep.cap', { max: formatUsd(cap), pct: details.minLeaderShareBps / 100 })
      : user && value > balance
        ? t('dep.tooMuch', { balance: formatUsd(balance) })
        : belowMin
          ? t('dep.belowMin', { min: formatUsd(tunables.minWithdrawal) })
          : null;
  const unlocks = details.lockupSeconds ? formatDay(now + details.lockupSeconds) : null;

  const submit = async () => {
    if (value === 0n || price === 0n) return;
    // Above this price (a move since the quote) the deposit reverts instead of buying in higher.
    const maxPrice = (price * (BPS + DEPOSIT_PRICE_ROOM_BPS)) / BPS;
    let sent = needsApproval
      ? await actions.depositWithPermit(value, maxPrice, sendCode)
      : await actions.deposit(value, maxPrice, sendCode);
    if (!sent && needsApproval && actions.permitFailed()) {
      txFlow.start(2);
      sent = (await actions.approveUsdc(value)) && (await actions.deposit(value, maxPrice, sendCode));
    }
    if (sent) setAmount('');
  };

  return {
    state,
    stopped: state.emergency,
    amount,
    setAmount: (text: string) => setAmount(text.replace(/[^0-9.]/g, '')),
    quick: (pct: number) => setAmount(formatUnits((max * BigInt(pct)) / 100n, USDC_DECIMALS)),
    value,
    balance,
    max,
    discounted,
    quote,
    needsApproval,
    error,
    unlocks,
    referrals,
    referral,
    storedCode,
    setStoredCode,
    sendCode,
    canSubmit: !(!user || value === 0n || value > max || closed || belowMin || !tunables || price === 0n),
    submit,
    pending: actions.pending,
    actionError: actions.error,
  };
}
