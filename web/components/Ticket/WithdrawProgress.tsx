'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import type { useWithdrawFlow, WithdrawItem } from '@/lib/hooks/useWithdrawFlow';
import { useNow } from '@/lib/hooks/useNow';
import { formatBps, formatUsd } from '@/lib/utils/format';
import Button from '@/ui/Button/Button';
import DotBar from '@/ui/DotBar/DotBar';
import Spinner from '@/ui/Spinner/Spinner';

import FinishWithGas from './FinishWithGas';
import styles from './Ticket.module.scss';

type Flow = ReturnType<typeof useWithdrawFlow>;

type Props = {
  flow: Flow;
  /** A cancelled withdrawal's "try again": the ticket's withdraw side opens with this band (bps). */
  onRetry: (bandBps: number) => void;
};

/**
 * The wallet's unfinished withdrawals of this vault, each with its steps: the closing round (a public vault: a chunk
 * of closes per call, with its progress), its resolution once the closes have landed (paid for what filled within
 * the band; the rest of the shares back), the payment, and what the page waits for. Read from the contract, so after
 * a reload the same list comes back with Resume.
 */
const WithdrawProgress: React.FC<Props> = ({ flow, onRetry }) => {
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
          onRetry={onRetry}
        />
      ))}
      {flow.error ? <p className={clsx(styles.msg, styles.err)}>{flow.error}</p> : null}
    </section>
  );
};

const Item: React.FC<{ item: WithdrawItem; flow: Flow; onRetry: (bandBps: number) => void }> = ({
  item,
  flow,
  onRetry,
}) => {
  const t = useTranslations('Ticket');
  const now = useNow(1_000);
  const { row, step, outcome } = item;
  const band = formatBps(row.maxSlippageBps);
  const closing = step.kind === 'send' && step.reason === 'close';
  const status =
    step.kind === 'done'
      ? outcome === 'cancelled'
        ? t('flow.cancelled', { band })
        : t('flow.done')
      : step.kind === 'wait'
        ? step.reason === 'credit'
          ? t('flow.waitCredit', { secs: Math.max(0, step.until - now) })
          : t('flow.waitLanding')
        : step.reason === 'close'
          ? item.queued
            ? t('flow.queued')
            : item.otherRound
              ? t('flow.closeOther')
              : t('flow.close')
          : step.reason === 'resolve'
            ? t('flow.resolve')
            : step.reason === 'pay'
              ? t('flow.pay')
              : t('flow.ask');
  // What the payment waits for, in one line the depositor cannot miss; the gas case gets its own action below.
  const pay =
    outcome === 'cancelled'
      ? null
      : item.pay === 'paid'
        ? t('pay.paid')
        : item.pay === 'covered'
          ? t('pay.covered')
          : item.pay === 'gas'
            ? t('pay.gas')
            : t('pay.transit');
  const resolvedLine =
    outcome === 'partial'
      ? t('flow.partial', { band, amount: formatUsd(row.assets) })
      : outcome === 'filled' && row.closes
        ? t('flow.filled', { band })
        : null;
  return (
    <div className={styles.flowItem}>
      <div className={styles.flowHead}>
        <b>{formatUsd(row.assets)}</b>
        <span>{outcome === 'cancelled' ? t('flow.back') : row.paid ? t('flow.paid') : t('flow.unpaid')}</span>
      </div>
      {pay ? <p className={clsx(styles.pay, item.pay === 'gas' && styles.payWarn)}>{pay}</p> : null}
      {row.paid ? null : <p className={styles.fixed}>{t('pay.fixed', { amount: formatUsd(row.assets) })}</p>}
      <ul className={styles.steps}>
        <li className={styles.done}>
          <i aria-hidden="true" />
          {t('flow.burned')}
        </li>
        {row.closes ? (
          <li className={item.roundSent ? styles.done : styles.act}>
            <i aria-hidden="true">{item.roundSent ? null : <Spinner />}</i>
            <span>
              {item.total !== null && item.sent !== null
                ? t('flow.roundProgress', { sent: item.sent, total: item.total, calls: item.callsLeft ?? 0 })
                : t('flow.round', { band })}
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
        {row.closes ? (
          <li className={row.resolved ? styles.done : styles.act}>
            <i aria-hidden="true">{row.resolved ? null : <Spinner />}</i>
            {row.resolved ? (resolvedLine ?? t('flow.resolved')) : t('flow.resolving')}
          </li>
        ) : null}
        {outcome === 'cancelled' ? null : (
          <li className={row.paid ? styles.done : styles.act}>
            <i aria-hidden="true">{row.paid ? null : <Spinner />}</i>
            {row.paid ? t('flow.received') : t('flow.toWallet')}
          </li>
        )}
      </ul>
      <p className={styles.why}>{status}</p>
      {outcome === 'cancelled' ? (
        <div className={styles.flowActions}>
          {item.wider !== null ? (
            <Button
              size="small"
              onClick={() => onRetry(item.wider as number)}
            >
              {t('flow.tryAgain', { band: formatBps(item.wider) })}
            </Button>
          ) : (
            <p className={styles.why}>{t('flow.widest')}</p>
          )}
          <Button
            size="small"
            theme="secondary"
            onClick={() => flow.dismiss(item)}
          >
            {t('flow.hide')}
          </Button>
        </div>
      ) : step.kind === 'done' ? (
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
