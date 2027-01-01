'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import { formatUnits } from 'viem';

import { AGENT_WITHDRAW_MARKETS } from '@/lib/config/constants';
import {
  formatBps,
  formatDateTime,
  formatDuration,
  formatSharePrice,
  formatShares,
  formatUsd,
  USDC_DECIMALS,
} from '@/lib/utils/format';
import Button from '@/ui/Button/Button';
import DotBar from '@/ui/DotBar/DotBar';

import GasNotice from './GasNotice';
import { QUICK_PCTS } from './side';
import styles from './Ticket.module.scss';
import { useWithdrawSide, type WithdrawSideArgs } from './useWithdrawSide';

const WithdrawSide: React.FC<WithdrawSideArgs> = (props) => {
  const { vault, price } = props;
  const t = useTranslations('Ticket');
  const vm = useWithdrawSide(props);

  if (vm.screen === 'connect')
    return (
      <p className={styles.tempty}>
        {t('wd.connect')}
        <br />
        {t('connectHint')}
      </p>
    );
  if (vm.screen === 'stopped') return <p className={styles.locked}>{t('wd.stopped')}</p>;
  // The wallet's share balance is a separate read: until it lands, "no shares" would be a wrong answer.
  if (vm.screen === 'reading')
    return (
      <p
        className={styles.tempty}
        role="status"
      >
        {t('wd.reading')}
      </p>
    );
  if (vm.screen === 'none') return <p className={styles.tempty}>{t('wd.none')}</p>;

  if (vm.screen === 'locked') {
    return (
      <div className={styles.locked}>
        {t('wd.locked', {
          value: formatUsd(vm.value),
          left: formatDuration(vm.lockedUntil - vm.now),
          date: formatDateTime(vm.lockedUntil * 1000),
        })}
        <DotBar
          value={vm.served}
          max={1}
          tone="warn"
          className={styles.lockd}
          label={t('wd.lockLabel')}
          text={t('wd.lockText', { pct: Math.round(vm.served * 100) })}
        />
      </div>
    );
  }

  return (
    <>
      {vm.held > 0n ? (
        <div className={styles.alert}>
          {t('wd.held', { amount: formatUsd(vm.held) })}
          <Button
            size="small"
            theme="secondary"
            loading={vm.pending}
            onClick={vm.claimHeld}
          >
            {t('wd.heldClaim')}
          </Button>
        </div>
      ) : null}
      <GasNotice vault={vault} />
      <div className={styles.alab}>
        <label htmlFor="withdraw-amount">{t('amount')}</label>
        <span className={styles.num}>{t('wd.hold', { value: formatUsd(vm.value) })}</span>
      </div>
      <label className={clsx(styles.amt, vm.error && styles.bad)}>
        <input
          id="withdraw-amount"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0.00"
          value={vm.all ? formatUnits(vm.value, USDC_DECIMALS) : vm.amount}
          onChange={(event) => vm.setAmount(event.target.value)}
          aria-label={t('wd.amountLabel')}
        />
        <span>USD</span>
      </label>
      <div className={styles.quick}>
        {QUICK_PCTS.map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => vm.quick(p)}
          >
            {p === 100 ? t('all') : `${p}%`}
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
          <span>{t('wd.receive')}</span>
          <b>{vm.wanted > 0n ? formatUsd(vm.assets) : '—'}</b>
          <small>{t('wd.restLater')}</small>
          <small>{t('wd.roundFee')}</small>
        </div>
        <dl className={styles.kv}>
          <dt>{t('wd.shares')}</dt>
          <dd>{formatShares(vm.wanted)}</dd>
          <dt title={t('wd.priceHint')}>{t('wd.price')}</dt>
          <dd>{price ? formatSharePrice(price) : '—'}</dd>
          {vm.quote.performanceFee > 0n ? (
            <>
              <dt>{t('wd.performanceFee')}</dt>
              <dd>−{formatUsd(vm.quote.performanceFee)}</dd>
            </>
          ) : null}
          {vm.withdrawalFee !== null ? (
            <>
              <dt title={t('wd.closeHint', { close: formatBps(vm.withdrawalFee) })}>{t('wd.closeFee')}</dt>
              <dd>{vm.wanted > 0n ? `−${formatUsd(vm.closeFee)}` : '—'}</dd>
            </>
          ) : null}
        </dl>
      </div>
      <Button
        fullwidth
        className={styles.cta}
        disabled={!vm.canSubmit}
        loading={vm.pending}
        onClick={vm.submit}
      >
        {t('wd.cta')}
      </Button>
      <p className={styles.why}>{t('wd.paidNote')}</p>
      {vm.closing && vm.closing.left > 0 ? (
        <p className={styles.why}>{t('wd.marketsCapped', { max: AGENT_WITHDRAW_MARKETS, left: vm.closing.left })}</p>
      ) : null}
      {vm.actionError ? <p className={clsx(styles.msg, styles.err)}>{vm.actionError}</p> : null}
    </>
  );
};

export default WithdrawSide;
