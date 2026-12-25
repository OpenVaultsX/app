'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import InkArt from '@/components/VaultArt/InkArt';
import { Link, useRouter } from '@/i18n/routing';
import { formatCompactUsd, formatFraction, formatSignedFraction, shortAddress } from '@/lib/utils/format';
import type { ListedVault } from '@/lib/vaults/listing';

import { ModeTag, PriceCell } from './VaultCells';
import styles from './Landing.module.scss';

/** The tones of the little ink beside a vault's name: the panel's own colour as the paper. */
const ROW_INK = { paper: '#0f1112', indigo: '#2a3340' };

type Props = {
  vaults: ListedVault[];
  /** Share price (18 decimals) per lower-case address, read from each vault. */
  prices: Map<string, bigint | null>;
  loading: boolean;
  deployed: boolean;
};

const tone = (value: number | null | undefined) =>
  value === null || value === undefined ? undefined : value >= 0 ? styles.up : styles.down;

/** A row opens its vault; the name is the link for keyboards and screen readers. */
function useOpen() {
  const router = useRouter();
  return (event: React.MouseEvent<HTMLTableRowElement>, address: string) => {
    if ((event.target as HTMLElement).closest('a')) return;
    router.push(`/vault/${address}`);
  };
}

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
export const HeroTable: React.FC<Props & { total: number }> = ({ vaults, prices, loading, deployed, total }) => {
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
      <div className={styles.scroll}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th scope="col">{t('table.vault')}</th>
              <th
                scope="col"
                className={styles.wideOnly}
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
                className={styles.num}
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
                  <td>
                    <Link
                      href={`/vault/${vault.address}`}
                      className={styles.name}
                    >
                      {vault.name}
                    </Link>
                    <small>{shortAddress(vault.leader)}</small>
                  </td>
                  <td className={styles.wideOnly}>
                    <ModeTag vault={vault} />
                  </td>
                  <td className={styles.num}>{formatCompactUsd(vault.tvl)}</td>
                  <td className={clsx(styles.num, tone(vault.month))}>{formatSignedFraction(vault.month, 1)}</td>
                  <PriceCell price={prices.get(vault.address.toLowerCase()) ?? null} />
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
export const VaultTable: React.FC<Props> = ({ vaults, prices, loading, deployed }) => {
  const t = useTranslations('Landing');
  const open = useOpen();
  return (
    <div className={styles.scroll}>
      <table className={styles.table}>
        <thead>
          <tr>
            <th scope="col">{t('table.vault')}</th>
            <th
              scope="col"
              className={styles.wideOnly}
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
              className={styles.num}
            >
              {t('table.month')}
            </th>
            <th
              scope="col"
              className={clsx(styles.num, styles.wideOnly)}
            >
              {t('table.drawdown')}
            </th>
            <th
              scope="col"
              className={clsx(styles.num, styles.wideOnly)}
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
                <td>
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
                    <span>
                      <b>{vault.name}</b>
                      <small>
                        {shortAddress(vault.leader)}
                        <ModeTag
                          vault={vault}
                          className={styles.narrowOnly}
                        />
                      </small>
                    </span>
                  </Link>
                </td>
                <td className={styles.wideOnly}>
                  <ModeTag vault={vault} />
                </td>
                <td className={styles.num}>{formatCompactUsd(vault.tvl)}</td>
                <td className={clsx(styles.num, tone(vault.month))}>{formatSignedFraction(vault.month, 1)}</td>
                <td className={clsx(styles.num, styles.wideOnly)}>
                  {vault.drawdown == null ? '—' : `−${formatFraction(vault.drawdown)}`}
                </td>
                <PriceCell
                  price={prices.get(vault.address.toLowerCase()) ?? null}
                  className={styles.wideOnly}
                />
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
};
