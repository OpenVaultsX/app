'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import InkArt from '@/components/VaultArt/InkArt';
import { Link, useRouter } from '@/i18n/routing';
import { formatCompactUsd, formatFraction, formatSignedFraction, shortAddress } from '@/lib/utils/format';
import type { VaultStats } from '@/lib/vaults/stats';

import { ModeTag, PriceCell } from './VaultCells';
import styles from './Landing.module.scss';

/** The tones of the little ink beside a vault's name: the panel's own colour as the paper. */
const ROW_INK = { paper: '#0f1112', indigo: '#2a3340' };

type Props = {
  vaults: VaultStats[];
  loading: boolean;
  deployed: boolean;
};

/** A row opens its vault; the name is the link for keyboards and screen readers. */
function useOpen() {
  const router = useRouter();
  return (event: React.MouseEvent<HTMLTableRowElement>, address: string) => {
    if ((event.target as HTMLElement).closest('a')) return;
    router.push(`/vault/${address}`);
  };
}

const tone = (value: number | null | undefined) =>
  value === null || value === undefined ? undefined : value >= 0 ? styles.up : styles.down;

/**
 * The line under a vault's name: its leader, and its mode tags once the table is too narrow for the Mode column
 * (Landing.module.scss, "Vault tables fit their box").
 */
const Sub: React.FC<{ vault: VaultStats }> = ({ vault }) => (
  <small className={styles.sub}>
    <span className={styles.addr}>{shortAddress(vault.leader)}</span>
    <span className={styles.foldMode}>
      <ModeTag vault={vault} />
    </span>
  </small>
);

/** The 30-day return as its own column, while the table is wide enough for it. */
const MonthCell: React.FC<{ month: number | null }> = ({ month }) => (
  <td className={clsx(styles.num, styles.colMonth, tone(month))}>{formatSignedFraction(month, 1)}</td>
);

/** The same return under the share price, once the 30d column has folded. */
const MonthFold: React.FC<{ month: number | null }> = ({ month }) => (
  <small className={clsx(styles.foldMonth, tone(month))}>{formatSignedFraction(month, 1)}</small>
);

/** What shows instead of rows: loading, no factory on this network, or no vault yet. */
const Empty: React.FC<{ loading: boolean; deployed: boolean; columns: number }> = ({ loading, deployed, columns }) => {
  const t = useTranslations('Landing');
  return (
    <tr className={styles.emptyRow}>
      <td colSpan={columns}>
        {loading ? (
          t('table.loading')
        ) : !deployed ? (
          t('table.notDeployed')
        ) : (
          <>
            {t('table.empty')} <Link href="/create">{t('table.createFirst')}</Link>
          </>
        )}
      </td>
    </tr>
  );
};

/** The hero's table: the largest vaults with their live share price. */
export const HeroTable: React.FC<Props & { total: number }> = ({ vaults, loading, deployed, total }) => {
  const t = useTranslations('Landing');
  const open = useOpen();
  return (
    <div
      className={styles.floating}
      aria-label={t('table.title')}
    >
      <header>
        <b>{t('table.title')}</b>
        <span className={styles.liveTag}>{t('table.live')}</span>
        <span className={styles.spacer} />
        <Link href="/app">{t('table.all', { count: total })}</Link>
      </header>
      <div className={styles.fit}>
        <table className={clsx(styles.table, styles.heroTable)}>
          <thead>
            <tr>
              <th scope="col">{t('table.vault')}</th>
              <th
                scope="col"
                className={styles.colMode}
              >
                {t('table.mode')}
              </th>
              <th
                scope="col"
                className={styles.num}
              >
                {t('table.tvl')}
              </th>
              <th
                scope="col"
                className={clsx(styles.num, styles.colMonth)}
              >
                {t('table.month')}
              </th>
              <th
                scope="col"
                className={styles.num}
              >
                {t('table.price')}
              </th>
            </tr>
          </thead>
          <tbody>
            {vaults.length === 0 ? (
              <Empty
                loading={loading}
                deployed={deployed}
                columns={5}
              />
            ) : (
              vaults.map((vault) => (
                <tr
                  key={vault.address}
                  onClick={(event) => open(event, vault.address)}
                >
                  <td className={styles.vaultCell}>
                    <Link
                      href={`/vault/${vault.address}`}
                      className={styles.name}
                    >
                      {vault.name}
                    </Link>
                    <Sub vault={vault} />
                  </td>
                  <td className={styles.colMode}>
                    <ModeTag vault={vault} />
                  </td>
                  <td className={styles.num}>{formatCompactUsd(vault.tvl)}</td>
                  <MonthCell month={vault.month} />
                  <PriceCell price={vault.sharePrice}>
                    <MonthFold month={vault.month} />
                  </PriceCell>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <footer>
        <span>{t('table.source')}</span>
      </footer>
    </div>
  );
};

/** Section 07: every vault on the platform, each with its own ink. */
export const VaultTable: React.FC<Props> = ({ vaults, loading, deployed }) => {
  const t = useTranslations('Landing');
  const open = useOpen();
  return (
    <div className={styles.fit}>
      <table className={clsx(styles.table, styles.listTable)}>
        <thead>
          <tr>
            <th scope="col">{t('table.vault')}</th>
            <th
              scope="col"
              className={styles.colMode}
            >
              {t('table.mode')}
            </th>
            <th
              scope="col"
              className={styles.num}
            >
              {t('table.tvl')}
            </th>
            <th
              scope="col"
              className={clsx(styles.num, styles.colMonth)}
            >
              {t('table.month')}
            </th>
            <th
              scope="col"
              className={clsx(styles.num, styles.colDrawdown)}
            >
              {t('table.drawdown')}
            </th>
            <th
              scope="col"
              className={styles.num}
            >
              {t('table.price')}
            </th>
          </tr>
        </thead>
        <tbody>
          {vaults.length === 0 ? (
            <Empty
              loading={loading}
              deployed={deployed}
              columns={6}
            />
          ) : (
            vaults.map((vault) => (
              <tr
                key={vault.address}
                onClick={(event) => open(event, vault.address)}
              >
                <td className={styles.vaultCell}>
                  <Link
                    href={`/vault/${vault.address}`}
                    className={styles.vaultName}
                  >
                    <span className={styles.ink}>
                      <InkArt
                        address={vault.address}
                        monthReturn={vault.month}
                        tones={ROW_INK}
                      />
                    </span>
                    <span className={styles.vaultText}>
                      <b>{vault.name}</b>
                      <Sub vault={vault} />
                    </span>
                  </Link>
                </td>
                <td className={styles.colMode}>
                  <ModeTag vault={vault} />
                </td>
                <td className={styles.num}>{formatCompactUsd(vault.tvl)}</td>
                <MonthCell month={vault.month} />
                <td className={clsx(styles.num, styles.colDrawdown)}>
                  {vault.monthDrawdown == null ? '—' : `−${formatFraction(vault.monthDrawdown)}`}
                </td>
                <PriceCell price={vault.sharePrice}>
                  <MonthFold month={vault.month} />
                </PriceCell>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
};
