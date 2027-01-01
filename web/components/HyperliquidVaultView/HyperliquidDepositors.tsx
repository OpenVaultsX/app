'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import fs from '@/components/Factsheet/Factsheet.module.scss';
import { formatSignedUsd, formatUsdValue, shortAddress } from '@/lib/utils/format';
import { formatAxisDate, LONG_SPAN } from '@/lib/utils/chartAxis';
import { buttonClass } from '@/ui/Button/Button';
import EmptyState from '@/ui/EmptyState/EmptyState';

import type { HyperliquidVaultModel } from './useHyperliquidVaultView';

/** The depositors tab once the list answered: every depositor with put-in, taken-out, equity and result. */
const HyperliquidDepositors: React.FC<{
  vm: HyperliquidVaultModel;
  rows: NonNullable<HyperliquidVaultModel['fullList']>;
}> = ({ vm, rows }) => {
  const t = useTranslations('HyperliquidVault');
  if (!rows.length) return <EmptyState title={t('dep.none')} />;
  return (
    <div className={fs.tw}>
      <p className={fs.note}>
        {vm.ledger
          ? t('dep.fullList', {
              count: vm.holdersNow ?? rows.filter((d) => d.holding).length,
              ever: vm.ledger.everDepositors ?? rows.length,
            })
          : t('dep.apiList')}
        {vm.ledger && !vm.ledger.complete ? ` ${t('dep.partial')}` : ''}
        {vm.ledger && vm.ledger.unknownDeposits.count > 0
          ? ` ${t('dep.unknown', { count: vm.ledger.unknownDeposits.count, usd: formatUsdValue(vm.ledger.unknownDeposits.usd) })}`
          : ''}
      </p>
      <table className={fs.tbl}>
        <thead>
          <tr>
            <th>{t('dep.wallet')}</th>
            <th className={fs.n}>{t('dep.since')}</th>
            <th className={fs.n}>{t('dep.putIn')}</th>
            <th className={fs.n}>{t('dep.takenOut')}</th>
            <th className={fs.n}>{t('dep.equity')}</th>
            <th className={fs.n}>{t('dep.result')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((d) => (
            <tr key={d.account}>
              <td
                className={fs.num}
                title={d.account}
              >
                {shortAddress(d.account)}
              </td>
              <td className={fs.n}>{d.since ? formatAxisDate(d.since, LONG_SPAN + 1) : '—'}</td>
              <td className={fs.n}>{d.putIn ? formatUsdValue(d.putIn) : '—'}</td>
              <td className={fs.n}>{d.takenOut ? formatUsdValue(d.takenOut) : '—'}</td>
              <td className={fs.n}>{d.holding && d.value !== null ? formatUsdValue(d.value) : t('dep.left')}</td>
              <td className={clsx(fs.n, d.result !== null && (d.result >= 0 ? fs.up : fs.dn))}>
                {d.result !== null && (d.putIn === null || d.putIn > 0) ? formatSignedUsd(d.result) : '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {vm.depositorPages.hasMore ? (
        <p className={fs.note}>
          <button
            type="button"
            className={buttonClass({ theme: 'secondary', size: 'small' })}
            onClick={vm.depositorPages.more}
            disabled={vm.depositorPages.loading}
          >
            {t('dep.more', { shown: rows.length })}
          </button>
        </p>
      ) : null}
      {!vm.ledger && vm.capped ? <p className={fs.note}>{t('followersCapped')}</p> : null}
    </div>
  );
};

export default HyperliquidDepositors;
