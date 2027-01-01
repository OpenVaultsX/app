'use client';

import React, { useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import { formatUnits, zeroAddress } from 'viem';
import { useReadContract } from 'wagmi';

import UsdcShortfall from '@/components/FundWallet/UsdcShortfall';
import ReferralCodeField from '@/components/Referrals/ReferralCodeField';
import { DEPOSIT_PRICE_ROOM_BPS } from '@/lib/config/constants';
import { OpenVault } from '@/lib/contracts';

import { useNow } from '@/lib/hooks/useNow';
import { usePlatformTunables } from '@/lib/hooks/usePlatformTunables';

import { useStoredReferralCode } from '@/lib/hooks/useReferralCode';
import { useCodeOwner, useReferralAccount } from '@/lib/hooks/useReferrals';

import { useVaultActions } from '@/lib/hooks/useVaultActions';

import { txFlow } from '@/lib/txStatus';
import { referralKey } from '@/lib/referrals/code';
import { TradingMode } from '@/lib/types/vault';
import {
  formatBps,
  formatPpm,
  formatDay,
  formatDuration,
  formatSharePrice,
  formatShares,
  formatUsd,
  parseAmount,
  shortAddress,
  USDC_DECIMALS,
} from '@/lib/utils/format';
import { sameAddress } from '@/lib/utils/address';
import { BPS, depositQuote, MIN_USEFUL_DEPOSIT } from '@/lib/vaults/math';
import { depositCapFor } from '@/lib/vaults/quotes';
import Button from '@/ui/Button/Button';

import { QUICK_PCTS, type SideProps } from './side';
import styles from './Ticket.module.scss';

const DepositSide: React.FC<SideProps> = ({ vault, details, position, user, price }) => {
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

  if (state.emergency) return <p className={styles.locked}>{t('dep.stopped')}</p>;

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

  return (
    <>
      {details.state.mode === TradingMode.Agent ? (
        <div className={styles.alert}>{t('dep.trust', { leader: shortAddress(state.leader) })}</div>
      ) : null}
      <div className={styles.alab}>
        <label htmlFor="deposit-amount">{t('amount')}</label>
        <span className={styles.num}>
          {user ? t('dep.balance', { balance: formatUsd(balance) }) : t('dep.minimum')}
        </span>
      </div>
      <label className={clsx(styles.amt, error && styles.bad)}>
        <input
          id="deposit-amount"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0.00"
          value={amount}
          onChange={(event) => setAmount(event.target.value.replace(/[^0-9.]/g, ''))}
          aria-label={t('dep.amountLabel')}
        />
        <span>USDC</span>
      </label>
      <div className={styles.quick}>
        {QUICK_PCTS.map((p) => (
          <button
            key={p}
            type="button"
            disabled={!user || max === 0n}
            onClick={() => setAmount(formatUnits((max * BigInt(p)) / 100n, USDC_DECIMALS))}
          >
            {p === 100 ? t('max') : `${p}%`}
          </button>
        ))}
      </div>
      {error ? (
        <p
          className={clsx(styles.msg, styles.err)}
          role="alert"
        >
          {error}
        </p>
      ) : null}
      <div className={styles.recv}>
        <div className={styles.rl}>
          <span>{t('dep.receive')}</span>
          <b>{value > 0n ? t('dep.shares', { shares: formatShares(quote.shares) }) : '—'}</b>
        </div>
        <dl className={styles.kv}>
          <dt title={t('dep.priceHint')}>{t('dep.price')}</dt>
          <dd>{price ? formatSharePrice(price) : '—'}</dd>
          <dt>{t('dep.platformFee', { fee: formatPpm(discounted ? 0 : details.platformEntryFeePpm) })}</dt>
          <dd>{value > 0n ? formatUsd(quote.platformFee) : '—'}</dd>
          {details.entryFeeBps ? (
            <>
              <dt>{t('dep.entryFee', { fee: formatBps(details.entryFeeBps) })}</dt>
              <dd>{value > 0n ? formatUsd(quote.entryFee) : '—'}</dd>
            </>
          ) : null}
          <dt>{t('dep.lockup')}</dt>
          <dd>
            {details.lockupSeconds
              ? t('dep.lockupValue', { time: formatDuration(details.lockupSeconds), date: unlocks ?? '' })
              : t('none')}
          </dd>
          <dt>{t('dep.performanceFee')}</dt>
          <dd>{t('dep.performanceValue', { fee: formatBps(details.performanceFeeBps) })}</dd>
          {!referrals ? null : referral.referrer ? (
            <>
              <dt title={t('dep.referrerHint')}>{t('dep.referrer')}</dt>
              <dd>{shortAddress(referral.referrer)}</dd>
            </>
          ) : sendCode ? (
            <>
              <dt title={t('dep.referralHint')}>{t('dep.referral')}</dt>
              <dd>{storedCode}</dd>
            </>
          ) : null}
        </dl>
        {!referrals ? <p className={styles.msg}>{t('dep.referralEarlier')}</p> : null}
        {discounted ? (
          <p className={styles.msg}>{t('dep.referralDiscount', { date: formatDay(referral.discountUntil) })}</p>
        ) : null}
        {referrals && user !== zeroAddress && referral.ready && !referral.referrer ? (
          <ReferralCodeField
            id="deposit-referral"
            value={storedCode}
            onChange={setStoredCode}
            emptyHint={t('dep.referralEmpty')}
          />
        ) : null}
      </div>
      {user && value > 0n ? <UsdcShortfall amount={value} /> : null}
      <Button
        fullwidth
        className={styles.cta}
        disabled={!user || value === 0n || value > max || closed || belowMin || !tunables || price === 0n}
        loading={actions.pending}
        onClick={submit}
      >
        {t('dep.cta')}
      </Button>
      <p className={styles.why}>
        {!user ? t('connectHint') : value === 0n ? t('dep.enter') : needsApproval ? t('dep.permit') : t('dep.once')}
      </p>
      {actions.error ? <p className={clsx(styles.msg, styles.err)}>{actions.error}</p> : null}
    </>
  );
};

export default DepositSide;
