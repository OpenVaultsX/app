'use client';

import React, { useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import { useAccount } from 'wagmi';

import { vaultHref } from '@/components/AppShell/appPaths';
import InkDot from '@/components/VaultArt/InkDot';
import { ModeTag, RiskBadge, SaveButton, useGapHint } from '@/components/VaultBits/VaultBits';
import { Link, useRouter } from '@/i18n/routing';
import {
  formatBps,
  formatCompactUsd,
  formatDrawdown,
  formatFraction,
  formatSignedFraction,
  shortAddress,
} from '@/lib/utils/format';
import { hasMonth, isLedBy, sortTable, type TableSort } from '@/lib/vaults/discover';
import type { VaultStats } from '@/lib/vaults/stats';
import { buttonClass } from '@/ui/Button/Button';

import styles from './Discover.module.scss';

const COLUMNS: TableSort[] = ['month', 'maxDrawdown', 'leaderStake', 'ageDays', 'tvl', 'feeBps'];

/** All vaults as a sortable table: one row per vault, the figures in columns, Save and Deposit at the end. */
const VaultTable: React.FC<{ vaults: VaultStats[]; empty: React.ReactNode }> = ({ vaults, empty }) => {
  const t = useTranslations('Discover');
  const { address } = useAccount();
  const router = useRouter();
  const hint = useGapHint();
  const [sort, setSort] = useState<{ key: TableSort; ascending: boolean }>({ key: 'month', ascending: false });
  const rows = sortTable(vaults, sort.key, sort.ascending);

  const cell = (v: VaultStats, key: TableSort) => {
    switch (key) {
      case 'month':
        return v.stopped ? t('table.stopped') : hasMonth(v) ? formatSignedFraction(v.month, 1) : t('table.new');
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
                className={clsx(styles.n, sort.key === key && styles.sorted)}
                aria-sort={sort.key === key ? (sort.ascending ? 'ascending' : 'descending') : 'none'}
              >
                <button
                  type="button"
                  onClick={() => setSort({ key, ascending: sort.key === key ? !sort.ascending : false })}
                >
                  {t(`table.${key}`)}
                  {sort.key === key ? (sort.ascending ? ' ↑' : ' ↓') : ''}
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
              const you = isLedBy(v, address);
              const href = vaultHref(v);
              return (
                <tr
                  key={v.address}
                  className={styles.click}
                  onClick={() => router.push(href)}
                >
                  <td>
                    <div className={styles.vn}>
                      <InkDot
                        seed={v.address}
                        monthReturn={v.month}
                      />
                      <div>
                        <Link
                          href={href}
                          onClick={(event) => event.stopPropagation()}
                        >
                          <b>{v.name}</b>
                        </Link>
                        <span>
                          {shortAddress(v.leader)}{' '}
                          <ModeTag
                            vault={v}
                            you={you}
                          />
                        </span>
                      </div>
                    </div>
                  </td>
                  <td>
                    <RiskBadge vault={v} />
                  </td>
                  {COLUMNS.map((key) => (
                    <td
                      key={key}
                      className={clsx(
                        styles.n,
                        key === 'month' && hasMonth(v) && !v.stopped && ((v.month ?? 0) >= 0 ? styles.up : styles.dn),
                      )}
                      title={key === 'tvl' ? undefined : hint(v, key)}
                    >
                      {cell(v, key)}
                    </td>
                  ))}
                  <td className={styles.rowActs}>
                    <SaveButton vault={v} />
                    {!you && !v.stopped ? (
                      <Link
                        href={`${href}#deposit`}
                        className={buttonClass({ size: 'small', className: styles.depositBtn })}
                        onClick={(event) => event.stopPropagation()}
                      >
                        {t('card.deposit')}
                      </Link>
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
