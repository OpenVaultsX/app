'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { vaultHref } from '@/components/AppShell/appPaths';
import { DepositAction, ModeTag, RiskBadge, SaveButton } from '@/components/VaultBits/VaultBits';
import { useGapHint } from '@/components/VaultBits/useVaultBits';
import VaultName from '@/components/VaultBits/VaultName';
import {
  formatBps,
  formatCompactUsd,
  formatDrawdown,
  formatFraction,
  formatSignedFraction,
  shortAddress,
} from '@/lib/utils/format';
import { hasPeriod, periodReturn, type Period, type TableSort } from '@/lib/vaults/discover';
import type { VaultStats } from '@/lib/vaults/stats';

import styles from './Discover.module.scss';
import { useVaultTable } from './useVaultTable';

const COLUMNS: TableSort[] = ['return', 'maxDrawdown', 'leaderStake', 'ageDays', 'tvl', 'feeBps'];

/** All vaults as a sortable table: one row per vault, the figures in columns, Save and Deposit at the end. The rows
 *  come in Discover's order until a column header is clicked; the return column reads `period`. */
const VaultTable: React.FC<{ vaults: VaultStats[]; period: Period; empty: React.ReactNode }> = ({
  vaults,
  period,
  empty,
}) => {
  const t = useTranslations('Discover');
  const hint = useGapHint();
  const vm = useVaultTable({ vaults, period });
  const { sort, rows, gapField } = vm;

  const cell = (v: VaultStats, key: TableSort) => {
    switch (key) {
      case 'return': {
        if (v.stopped) return t('table.stopped');
        const r = periodReturn(v, period);
        return r === null ? '—' : hasPeriod(v, period) ? formatSignedFraction(r, 1) : t('table.new');
      }
      case 'maxDrawdown':
        return formatDrawdown(v.maxDrawdown);
      case 'leaderStake':
        return formatFraction(v.leaderStake, 0);
      case 'ageDays':
        return v.ageDays === null ? '—' : t('card.days', { days: v.ageDays });
      case 'tvl':
        return formatCompactUsd(v.tvl);
      case 'feeBps':
        return v.feeBps === null ? '—' : formatBps(v.feeBps);
    }
  };

  return (
    <div className={styles.tw}>
      <table className={styles.tbl}>
        <thead>
          <tr>
            <th>{t('table.vault')}</th>
            <th>{t('table.risk')}</th>
            {COLUMNS.map((key) => (
              <th
                key={key}
                className={clsx(styles.n, sort?.key === key && styles.sorted)}
                aria-sort={sort?.key === key ? (sort.ascending ? 'ascending' : 'descending') : 'none'}
              >
                <button
                  type="button"
                  onClick={() => vm.sortBy(key)}
                >
                  {key === 'return' ? t(`table.returns.${period}`) : t(`table.${key}`)}
                  {sort?.key === key ? (sort.ascending ? ' ↑' : ' ↓') : ''}
                </button>
              </th>
            ))}
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={9}>{empty}</td>
            </tr>
          ) : (
            rows.map((v) => {
              const you = vm.isYours(v);
              const href = vaultHref(v);
              return (
                <tr
                  key={v.address}
                  className={styles.click}
                  onClick={() => vm.open(href)}
                >
                  <td>
                    <VaultName
                      vault={v}
                      href={href}
                      sub={
                        <>
                          {shortAddress(v.leader)}{' '}
                          <ModeTag
                            vault={v}
                            you={you}
                          />
                        </>
                      }
                    />
                  </td>
                  <td>
                    <RiskBadge
                      vault={v}
                      short
                    />
                  </td>
                  {COLUMNS.map((key) => (
                    <td
                      key={key}
                      className={clsx(
                        styles.n,
                        key === 'return' &&
                          hasPeriod(v, period) &&
                          !v.stopped &&
                          ((periodReturn(v, period) ?? 0) >= 0 ? styles.up : styles.dn),
                      )}
                      title={gapField(key) ? hint(v, gapField(key)!) : undefined}
                    >
                      {cell(v, key)}
                    </td>
                  ))}
                  <td className={styles.rowActs}>
                    <SaveButton vault={v} />
                    {!you && !v.stopped ? (
                      <DepositAction
                        vault={v}
                        href={href}
                        className={styles.depositBtn}
                        onClick={(event) => event.stopPropagation()}
                      />
                    ) : null}
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
};

export default VaultTable;
