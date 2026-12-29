'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import type { useWithdrawFlow, WithdrawItem } from '@/lib/hooks/useWithdrawFlow';
import { useNow } from '@/lib/hooks/useNow';
import { formatUsd } from '@/lib/utils/format';
import Button from '@/ui/Button/Button';
import DotBar from '@/ui/DotBar/DotBar';
import Spinner from '@/ui/Spinner/Spinner';

import FinishWithGas from './FinishWithGas';
import styles from './Ticket.module.scss';

type Flow = ReturnType<typeof useWithdrawFlow>;

/**
 * The wallet's unfinished withdrawals of this vault, each with its steps: the closing round (a chunk of closes per
 * call, with its progress), the closing cost held back until measured (OpenVault.closeCost), the payment, and what
 * the page waits for. Read from the contract, so after a reload the
 * same list comes back with Resume.
 */
const WithdrawProgress: React.FC<{ flow: Flow }> = ({ flow }) => {
  const t = useTranslations('Ticket');
  return (
    <section
      className={styles.progress}
      aria-label={t('flow.title')}
      aria-live="polite"
    >
      <h4>{t('flow.title')}</h4>
      {flow.items.map((item) => (
        <Item
          key={item.row.id.toString()}
          item={item}
          flow={flow}
        />
      ))}
      {flow.error ? <p className={clsx(styles.msg, styles.err)}>{flow.error}</p> : null}
    </section>
  );
};

const Item: React.FC<{ item: WithdrawItem; flow: Flow }> = ({ item, flow }) => {
  const t = useTranslations('Ticket');
  const now = useNow(1_000);
  const { row, step } = item;
  const closing = row.round > 0 && step.kind === 'send' && step.reason === 'close';
  const roundDone = item.roundSent;
  const status =
    step.kind === 'done'
      ? t('flow.done')
      : step.kind === 'wait'
        ? step.reason === 'quiet'
          ? item.hold === 'queued'
            ? t('flow.waitQueued')
            : t('flow.waitQuiet')
          : step.reason === 'retry'
            ? t('flow.waitRetry', { secs: Math.max(0, step.until - now) })
            : t('flow.waitLanding')
        : step.reason === 'close'
          ? t('flow.close')
          : step.reason === 'settle'
            ? t('flow.settle')
            : step.reason === 'pay'
              ? t('flow.pay')
              : t('flow.retry');
  // Funds requests wait while another withdrawal's closing cost is measured: say why the USDC is slower.
  const slower = item.measuringOther && !row.paid && item.roundSent && item.held === 0n;
  const amounts = { held: formatUsd(item.held), keep: formatUsd(item.keep), back: formatUsd(item.held - item.keep) };
  // What the payment waits for, in one line the depositor cannot miss; the gas case gets its own action below.
  const pay =
    item.pay === 'paid'
      ? t('pay.paid')
      : item.pay === 'covered'
        ? t('pay.covered')
        : item.pay === 'gas'
          ? t('pay.gas')
          : t('pay.transit');
  return (
    <div className={styles.flowItem}>
      <div className={styles.flowHead}>
        <b>{formatUsd(row.assets)}</b>
        <span>
          {item.refund ? `${t('flow.refund')}, ` : null}
          {row.paid ? t('flow.paid') : t('flow.unpaid')}
        </span>
      </div>
      <p className={clsx(styles.pay, item.pay === 'gas' && styles.payWarn)}>{pay}</p>
      {row.paid ? null : <p className={styles.fixed}>{t('pay.fixed', { amount: formatUsd(row.assets) })}</p>}
      <ul className={styles.steps}>
        <li className={styles.done}>
          <i aria-hidden="true" />
          {t('flow.burned')}
        </li>
        {row.round > 0 ? (
          <li className={roundDone ? styles.done : styles.act}>
            <i aria-hidden="true">{roundDone ? null : <Spinner />}</i>
            <span>
              {item.total !== null && item.sent !== null
                ? t('flow.roundProgress', { sent: item.sent, total: item.total, calls: item.callsLeft ?? 0 })
                : t('flow.round')}
              {item.total !== null && item.sent !== null ? (
                <DotBar
                  value={item.sent}
                  max={Math.max(1, item.total)}
                  rows={2}
                  className={styles.flowBar}
                  label={t('flow.roundLabel')}
                  text={t('flow.roundText', { sent: item.sent, total: item.total })}
                />
              ) : null}
            </span>
          </li>
        ) : null}
        {item.held > 0n ? (
          <li className={styles.act}>
            <i aria-hidden="true">
              <Spinner />
            </i>
            {t(`flow.hold.${item.hold}`, amounts)}
          </li>
        ) : null}
        <li className={row.paid ? styles.done : styles.act}>
          <i aria-hidden="true">{row.paid ? null : <Spinner />}</i>
          {row.paid ? t('flow.received') : t('flow.toWallet')}
        </li>
      </ul>
      <p className={styles.why}>{status}</p>
      {slower ? <p className={styles.why}>{t('flow.measuringOther')}</p> : null}
      {item.pay === 'gas' ? (
        <FinishWithGas
          walletHype={flow.walletHype}
          pending={flow.pending}
          onFinish={() => void flow.finishWithGas(item)}
        />
      ) : step.kind === 'send' ? (
        item.auto ? (
          <Button
            fullwidth
            size="small"
            theme="secondary"
            loading={flow.pending}
            onClick={() => void flow.send(item)}
          >
            {closing ? t('flow.sendClose') : t('flow.sendNow')}
          </Button>
        ) : (
          <Button
            fullwidth
            size="small"
            loading={flow.pending}
            onClick={() => flow.resume(item)}
          >
            {t('flow.resume')}
          </Button>
        )
      ) : null}
      {item.auto && step.kind !== 'done' && item.pay !== 'gas' ? (
        <p className={styles.why}>{t('flow.keepOpen')}</p>
      ) : null}
    </div>
  );
};

export default WithdrawProgress;
