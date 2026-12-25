'use client';

import React from 'react';
import clsx from 'clsx';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { vaultHref } from '@/components/AppShell/AppShell';
import Sparkline from '@/components/Sparkline/Sparkline';
import InkDot from '@/components/VaultArt/InkDot';
import { leaderName, ModeTag, RiskBadge } from '@/components/VaultBits/VaultBits';
import { Link, useRouter } from '@/i18n/routing';
import { useSavedVaults } from '@/lib/hooks/useStored';
import { useVaultStats } from '@/lib/hooks/useVaultStats';
import { formatCompactUsd, formatDuration, formatFraction, formatSignedFraction } from '@/lib/utils/format';
import { COMPARE_MAX, parseCompare, toggleCompare } from '@/lib/vaults/deck';
import { exposureCap, hasMonth } from '@/lib/vaults/discover';
import type { VaultStats } from '@/lib/vaults/stats';

import styles from './Compare.module.scss';

/**
 * Up to three saved vaults side by side: the same figures as their cards and pages, "—" where one is not known.
 * The vaults are in the link (`?v=`), so a comparison can be shared; the saved list picks them.
 */
const Compare: React.FC = () => {
  const t = useTranslations('Compare');
  const router = useRouter();
  const picked = parseCompare(useSearchParams().get('v'));
  const { stats } = useVaultStats();
  const [saved] = useSavedVaults();
  const vaults = picked
    .map((a) => stats.find((v) => v.address.toLowerCase() === a))
    .filter((v): v is VaultStats => Boolean(v));
  const savedRows = saved
    .map((a) => stats.find((v) => v.address.toLowerCase() === a))
    .filter((v): v is VaultStats => Boolean(v));
  const toggle = (address: string) => {
    const next = toggleCompare(picked, address);
    if (!next.refused) router.replace(`/compare?v=${next.picks.join(',')}`);
  };
  const tone = (value: number | null | undefined) => (value == null ? undefined : value >= 0 ? styles.up : styles.dn);
  const rows: [string, (v: VaultStats) => React.ReactNode][] = [
    [
      t('month'),
      (v) => (
        <span className={hasMonth(v) ? tone(v.month) : undefined}>
          {hasMonth(v) ? formatSignedFraction(v.month, 1) : t('new')}
        </span>
      ),
    ],
    [t('since'), (v) => <span className={tone(v.sinceLaunch)}>{formatSignedFraction(v.sinceLaunch, 1)}</span>],
    [t('drawdown'), (v) => (v.maxDrawdown ? `−${formatFraction(v.maxDrawdown)}` : '—')],
    [t('risk'), (v) => <RiskBadge vault={v} />],
    [t('tvl'), (v) => formatCompactUsd(v.tvl)],
    [t('depositors'), (v) => (v.depositors === null ? '—' : `${v.depositors}${v.depositorsCapped ? '+' : ''}`)],
    [t('inProfit'), (v) => formatFraction(v.inProfit ?? null, 0)],
    [t('median'), (v) => formatSignedFraction(v.medianResult ?? null, 1)],
    [t('stake'), (v) => formatFraction(v.leaderStake, 0)],
    [t('fee'), (v) => (v.feeBps === null ? '—' : formatFraction(v.feeBps / 10_000, 0))],
    [
      t('lockup'),
      (v) => (v.lockupSeconds === null ? '—' : v.lockupSeconds ? formatDuration(v.lockupSeconds) : t('none')),
    ],
    [t('mode'), (v) => <ModeTag vault={v} />],
    [
      t('exposure'),
      (v) => {
        const cap = exposureCap(v);
        return cap === 'offchain' ? t('offchain') : cap === 'none' ? t('noCap') : cap === null ? '—' : `${cap}x`;
      },
    ],
    [t('markets'), (v) => v.markets?.join(', ') || (v.mode === 'api' ? t('anyMarket') : '—')],
    [
      t('history'),
      (v) =>
        v.history.length >= 2 ? (
          <Sparkline
            values={v.history.map((p) => p.value)}
            area
            className={styles.spark}
          />
        ) : (
          '—'
        ),
    ],
  ];

  return (
    <div className={styles.page}>
      <section className={styles.card}>
        <header>
          <h3>{t('pick', { max: COMPARE_MAX })}</h3>
        </header>
        {savedRows.length ? (
          <ul className={styles.picks}>
            {savedRows.map((v) => {
              const on = picked.includes(v.address.toLowerCase());
              return (
                <li key={v.address}>
                  <label>
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={!on && picked.length >= COMPARE_MAX}
                      onChange={() => toggle(v.address)}
                    />
                    {v.name}
                  </label>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className={styles.note}>{t('noneSaved')}</p>
        )}
        {picked.length >= COMPARE_MAX ? <p className={styles.note}>{t('max', { max: COMPARE_MAX })}</p> : null}
      </section>
      {vaults.length ? (
        <section className={clsx(styles.card, styles.tw)}>
          <table className={styles.tbl}>
            <thead>
              <tr>
                <th />
                {vaults.map((v) => (
                  <th key={v.address}>
                    <Link
                      href={vaultHref(v)}
                      className={styles.vn}
                    >
                      <InkDot
                        seed={v.address}
                        monthReturn={v.month}
                      />
                      <span>
                        <b>{v.name}</b>
                        <small>{leaderName(v)}</small>
                      </span>
                    </Link>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(([label, cell]) => (
                <tr key={label}>
                  <th>{label}</th>
                  {vaults.map((v) => (
                    <td key={v.address}>{cell(v)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : (
        <p className={styles.note}>{t('empty')}</p>
      )}
    </div>
  );
};

export default Compare;
