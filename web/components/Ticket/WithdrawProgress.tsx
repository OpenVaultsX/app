'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import type { useWithdrawFlow, WithdrawItem } from '@/lib/hooks/useWithdrawFlow';
import { useNow } from '@/lib/hooks/useNow';
import { formatUsd, formatShares } from '@/lib/utils/format';
import Button from '@/ui/Button/Button';
import DotBar from '@/ui/DotBar/DotBar';
import Spinner from '@/ui/Spinner/Spinner';

import FinishWithGas from './FinishWithGas';
import styles from './Ticket.module.scss';

type Flow = ReturnType<typeof useWithdrawFlow>;

type Props = {
  flow: Flow;
};

/**
 * The wallet's unpaid withdrawals of this vault, each with its place in the queue and what its payment waits for:
 * the closing rounds the vault sends while it is short (a public vault: a chunk of closes per call, with its
 * progress), the USDC on its way from Hyperliquid, the payment. The shares wait in the queue and are paid at the
 * share price of the call that pays them, less the closing charge fixed at the request; the amount shown is what
 * they would get today. Read from the contract, so after a reload the same list comes back with Resume.
 */
const WithdrawProgress: React.FC<Props> = ({ flow }) => {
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
  const status =
    item.stopped && !row.paid
      ? t('flow.stopped')
      : step.kind === 'done'
        ? t('flow.done')
        : step.kind === 'wait'
          ? step.reason === 'credit'
            ? t('flow.waitCredit', { secs: Math.max(0, step.until - now) })
            : t('flow.waitLanding')
          : step.reason === 'pay'
            ? t('flow.pay')
            : item.roundOpen
              ? t('flow.chunk')
              : t('flow.process');
  // What the payment waits for, in one line the depositor cannot miss; the gas case gets its own action below.
  const pay =
    item.stopped && !row.paid
      ? t('pay.stopped')
      : item.pay === 'paid'
        ? t('pay.paid')
        : item.pay === 'covered'
          ? t('pay.covered')
          : item.pay === 'gas'
            ? t('pay.gas')
            : t('pay.transit');
  return (
    <div className={styles.flowItem}>
      <div className={styles.flowHead}>
        <b>{formatUsd(row.paid ? row.paidAssets : item.estimate + row.paidAssets)}</b>
        <span>
          {row.paid ? t('flow.paid') : item.ahead > 0 ? t('flow.ahead', { count: item.ahead }) : t('flow.unpaid')}
        </span>
      </div>
      <p className={clsx(styles.pay, item.pay === 'gas' && styles.payWarn)}>{pay}</p>
      {row.paid || item.stopped ? null : (
        <p className={styles.fixed}>
          {t('pay.waiting', { shares: formatShares(row.unpaid), paid: formatUsd(row.paidAssets) })}
        </p>
      )}
      <ul className={styles.steps}>
        <li className={styles.done}>
          <i aria-hidden="true" />
          {t('flow.burned')}
        </li>
        {item.roundOpen ? (
          <li className={styles.act}>
            <i aria-hidden="true">
              <Spinner />
            </i>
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
        <li className={row.paid ? styles.done : styles.act}>
          <i aria-hidden="true">{row.paid ? null : <Spinner />}</i>
          {row.paid ? t('flow.received') : t('flow.toWallet')}
        </li>
      </ul>
      <p className={styles.why}>{status}</p>
      {step.kind === 'done' ? (
        <Button
          fullwidth
          size="small"
          theme="secondary"
          onClick={() => flow.dismiss(item)}
        >
          {t('flow.hide')}
        </Button>
      ) : item.pay === 'gas' ? (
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
            {step.reason === 'pay' ? t('flow.sendNow') : t('flow.sendProcess')}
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
