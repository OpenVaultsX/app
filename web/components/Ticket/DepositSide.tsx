'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import { zeroAddress } from 'viem';

import UsdcShortfall from '@/components/FundWallet/UsdcShortfall';
import ReferralCodeField from '@/components/Referrals/ReferralCodeField';
import { TradingMode } from '@/lib/types/vault';
import {
  formatBps,
  formatPpm,
  formatDay,
  formatDuration,
  formatSharePrice,
  formatShares,
  formatUsd,
  shortAddress,
} from '@/lib/utils/format';
import Button from '@/ui/Button/Button';

import { QUICK_PCTS, type SideProps } from './side';
import styles from './Ticket.module.scss';
import { useDepositSide } from './useDepositSide';

const DepositSide: React.FC<SideProps> = (props) => {
  const { details, user, price } = props;
  const t = useTranslations('Ticket');
  const vm = useDepositSide(props);

  if (vm.stopped) return <p className={styles.locked}>{t('dep.stopped')}</p>;

  return (
    <>
      {details.state.mode === TradingMode.Agent ? (
        <div className={styles.alert}>{t('dep.trust', { leader: shortAddress(vm.state.leader) })}</div>
      ) : null}
      <div className={styles.alab}>
        <label htmlFor="deposit-amount">{t('amount')}</label>
        <span className={styles.num}>
          {user ? t('dep.balance', { balance: formatUsd(vm.balance) }) : t('dep.minimum')}
        </span>
      </div>
      <label className={clsx(styles.amt, vm.error && styles.bad)}>
        <input
          id="deposit-amount"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0.00"
          value={vm.amount}
          onChange={(event) => vm.setAmount(event.target.value)}
          aria-label={t('dep.amountLabel')}
        />
        <span>USDC</span>
      </label>
      <div className={styles.quick}>
        {QUICK_PCTS.map((p) => (
          <button
            key={p}
            type="button"
            disabled={!user || vm.max === 0n}
            onClick={() => vm.quick(p)}
          >
            {p === 100 ? t('max') : `${p}%`}
          </button>
        ))}
      </div>
      {vm.error ? (
        <p
          className={clsx(styles.msg, styles.err)}
          role="alert"
        >
          {vm.error}
        </p>
      ) : null}
      <div className={styles.recv}>
        <div className={styles.rl}>
          <span>{t('dep.receive')}</span>
          <b>{vm.value > 0n ? t('dep.shares', { shares: formatShares(vm.quote.shares) }) : '—'}</b>
        </div>
        <dl className={styles.kv}>
          <dt title={t('dep.priceHint')}>{t('dep.price')}</dt>
          <dd>{price ? formatSharePrice(price) : '—'}</dd>
          <dt>{t('dep.platformFee', { fee: formatPpm(vm.discounted ? 0 : details.platformEntryFeePpm) })}</dt>
          <dd>{vm.value > 0n ? formatUsd(vm.quote.platformFee) : '—'}</dd>
          {details.entryFeeBps ? (
            <>
              <dt>{t('dep.entryFee', { fee: formatBps(details.entryFeeBps) })}</dt>
              <dd>{vm.value > 0n ? formatUsd(vm.quote.entryFee) : '—'}</dd>
            </>
          ) : null}
          <dt>{t('dep.lockup')}</dt>
          <dd>
            {details.lockupSeconds
              ? t('dep.lockupValue', { time: formatDuration(details.lockupSeconds), date: vm.unlocks ?? '' })
              : t('none')}
          </dd>
          <dt>{t('dep.performanceFee')}</dt>
          <dd>{t('dep.performanceValue', { fee: formatBps(details.performanceFeeBps) })}</dd>
          {!vm.referrals ? null : vm.referral.referrer ? (
            <>
              <dt title={t('dep.referrerHint')}>{t('dep.referrer')}</dt>
              <dd>{shortAddress(vm.referral.referrer)}</dd>
            </>
          ) : vm.sendCode ? (
            <>
              <dt title={t('dep.referralHint')}>{t('dep.referral')}</dt>
              <dd>{vm.storedCode}</dd>
            </>
          ) : null}
        </dl>
        {!vm.referrals ? <p className={styles.msg}>{t('dep.referralEarlier')}</p> : null}
        {vm.discounted ? (
          <p className={styles.msg}>{t('dep.referralDiscount', { date: formatDay(vm.referral.discountUntil) })}</p>
        ) : null}
        {vm.referrals && user !== zeroAddress && vm.referral.ready && !vm.referral.referrer ? (
          <ReferralCodeField
            id="deposit-referral"
            value={vm.storedCode}
            onChange={vm.setStoredCode}
            emptyHint={t('dep.referralEmpty')}
          />
        ) : null}
      </div>
      {user && vm.value > 0n ? <UsdcShortfall amount={vm.value} /> : null}
      <Button
        fullwidth
        className={styles.cta}
        disabled={!vm.canSubmit}
        loading={vm.pending}
        onClick={vm.submit}
      >
        {t('dep.cta')}
      </Button>
      <p className={styles.why}>
        {!user
          ? t('connectHint')
          : vm.value === 0n
            ? t('dep.enter')
            : vm.needsApproval
              ? t('dep.permit')
              : t('dep.once')}
      </p>
      {vm.actionError ? <p className={clsx(styles.msg, styles.err)}>{vm.actionError}</p> : null}
    </>
  );
};

export default DepositSide;
