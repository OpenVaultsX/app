'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { vaultHref } from '@/components/AppShell/appPaths';
import Ticket from '@/components/Ticket/Ticket';
import KeyFigure, { KeyStrip } from '@/components/KeyFigure/KeyFigure';
import InkDot from '@/components/VaultArt/InkDot';
import { ModeTag } from '@/components/VaultBits/VaultBits';
import VaultName from '@/components/VaultBits/VaultName';
import { Link } from '@/i18n/routing';
import {
  formatCompactUsd,
  formatFraction,
  formatSignedFraction,
  formatSignedUsd,
  formatUsdValue,
  shortAddress,
} from '@/lib/utils/format';
import { buttonClass } from '@/ui/Button/Button';

import Holdings from './Holdings';
import InProgress from './InProgress';
import styles from './Portfolio.module.scss';
import { usePortfolio } from './usePortfolio';

/**
 * The wallet's money: withdrawals still in progress first (finished from here, as on the vault page: a waiting one
 * must not be lost on leaving that page), then value and result, holdings with their share of the portfolio and when
 * each can be withdrawn, and the vaults it leads.
 */
const Portfolio: React.FC = () => {
  const t = useTranslations('Portfolio');
  const vm = usePortfolio();
  const { address, rows, led, total, earned, putIn, known, withdrawable, free, freeTarget } = vm;

  if (!address)
    return (
      <div className={styles.gate}>
        <InkDot
          seed="portfolio-gate"
          monthReturn={null}
          className={styles.gink}
        />
        <h3>{t('gate.title')}</h3>
        <p>{t('gate.body')}</p>
        <p className={styles.note}>{t('gate.hint')}</p>
      </div>
    );

  return (
    <div className={styles.page}>
      <InProgress
        vaults={vm.inProgress}
        user={address}
      />
      {!vm.ready ? (
        <KeyStrip
          columns={3}
          className={styles.kpis}
        >
          {(['kpi.value', 'kpi.result', 'kpi.now'] as const).map((key) => (
            <KeyFigure
              key={key}
              label={t(key)}
              value="—"
              sub={' '}
            />
          ))}
        </KeyStrip>
      ) : rows.length === 0 ? (
        <div className={styles.gate}>
          <InkDot
            seed="portfolio-empty"
            monthReturn={null}
            className={styles.gink}
          />
          <h3>{vm.isLoading ? t('loading') : t('empty.title')}</h3>
          {vm.isLoading ? null : (
            <>
              <p>{t('empty.body')}</p>
              <Link
                href="/app"
                className={buttonClass()}
              >
                {t('empty.cta')}
              </Link>
            </>
          )}
        </div>
      ) : (
        <>
          <KeyStrip
            columns={3}
            className={styles.kpis}
          >
            <KeyFigure
              label={t('kpi.value')}
              value={formatUsdValue(total)}
              sub={t('kpi.valueSub', { count: rows.length, wallet: shortAddress(address) })}
            />
            <KeyFigure
              label={t('kpi.result')}
              value={known ? formatSignedUsd(earned) : '—'}
              sub={known ? t('kpi.resultSub', { pct: formatSignedFraction(putIn > 0 ? earned / putIn : null, 1) }) : ''}
              tone={earned > 0 ? styles.up : earned < 0 ? styles.dn : undefined}
            />
            <KeyFigure
              label={t('kpi.now')}
              value={formatUsdValue(withdrawable)}
              sub={withdrawable < total - 0.01 ? t('kpi.nowLocked') : t('kpi.nowAll')}
            />
          </KeyStrip>
          {free ? (
            <section
              className={clsx(styles.card, styles.free)}
              role="status"
            >
              <header>
                <h3>{t('free.title', { amount: formatUsdValue(free.usd) })}</h3>
              </header>
              <div className={styles.flowBody}>
                <p>{t('free.body')}</p>
                <Link
                  href={freeTarget ? vaultHref(freeTarget) : `/hyperliquid/${free.target ?? ''}`}
                  className={buttonClass({ size: 'small' })}
                >
                  {t('free.action')}
                </Link>
              </div>
            </section>
          ) : null}
          <Holdings
            rows={vm.rows}
            total={total}
            lockOf={vm.lockOf}
            withdraw={vm.withdraw}
          />
        </>
      )}
      {led.length ? (
        <section className={styles.card}>
          <header>
            <h3>{t('led.title')}</h3>
          </header>
          <div className={styles.tw}>
            <table className={styles.tbl}>
              <tbody>
                {led.map((v) => (
                  <tr key={v.address}>
                    <td>
                      <VaultName
                        vault={v}
                        href={vaultHref(v)}
                        cellLink
                        sub={<ModeTag vault={v} />}
                      />
                    </td>
                    <td className={styles.n}>{formatCompactUsd(v.tvl)}</td>
                    <td className={styles.n}>{t('led.depositors', { count: v.depositors ?? 0 })}</td>
                    <td className={styles.n}>{t('led.stake', { pct: formatFraction(v.leaderStake, 0) })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
      <dialog
        ref={vm.dialog}
        className={styles.dialog}
        aria-label={t('holdings.withdraw')}
        onClick={vm.backdrop}
        onClose={vm.closed}
      >
        <div className={styles.dialogPanel}>
          <button
            type="button"
            className={styles.close}
            aria-label={t('close')}
            onClick={vm.closeDialog}
          >
            ×
          </button>
          {vm.withdrawing ? (
            <Ticket
              vault={vm.withdrawing}
              initialSide="withdraw"
            />
          ) : null}
        </div>
      </dialog>
    </div>
  );
};

export default Portfolio;
