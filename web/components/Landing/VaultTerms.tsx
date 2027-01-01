'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { Link } from '@/i18n/routing';
import { deployments } from '@/lib/contracts/generated/deployments';
import { chain } from '@/lib/config/network';
import { useMarkets } from '@/lib/hooks/useMarkets';
import { usePlatformTunables } from '@/lib/hooks/usePlatformTunables';
import { useVaultContract } from '@/lib/hooks/useVaultContract';
import { TradingMode } from '@/lib/types/vault';
import { formatBps, formatDuration, formatPpm, shortAddress } from '@/lib/utils/format';
import { withdrawalFeeBps } from '@/lib/vaults/contract';
import { drawdownStopOff } from '@/lib/vaults/math';
import type { VaultStats } from '@/lib/vaults/stats';

import { MAX_OPEN } from './facts';
import styles from './Landing.module.scss';

/** Code a vault runs on HyperEVM mainnet, verified on Sourcify (README, "Deployed contracts"). */
const MAINNET = 999;
const sourcifyUrl = (address: string) => `https://repo.sourcify.dev/${MAINNET}/${address}`;

type Row = { label: string; value: string; note?: string };

/** The fixed terms of one live vault, read from its contract. */
const TermsTable: React.FC<{ address: Address }> = ({ address }) => {
  const t = useTranslations('Landing');
  const { details } = useVaultContract(address);
  const tunables = usePlatformTunables(details?.factory ?? undefined);
  const markets = useMarkets();
  // A market the list does not know reads `#asset`.
  const names =
    details?.markets.map((asset) => markets.data?.find((market) => market.asset === asset)?.coin ?? `#${asset}`) ?? [];
  /** The withdrawal fee to the platform, bps; null when the vault has none (no row). */
  const withdrawalFee = details ? withdrawalFeeBps(details) : null;

  if (!details) return <p className={styles.panelNote}>{t('terms.loading')}</p>;

  const strict = details.state.mode === TradingMode.Strict;
  const rows: Row[] = [
    ...(strict
      ? [
          {
            label: t('terms.rows.markets'),
            value: names.length ? names.join(', ') : '—',
            note: t('terms.rows.marketsNote', { count: names.length, max: MAX_OPEN }),
          },
          {
            label: t('terms.rows.orderPrice'),
            value: t('terms.rows.orderPriceValue', { band: formatBps(details.priceBandBps) }),
            note: t('terms.rows.orderPriceNote'),
          },
          {
            label: t('terms.rows.maxOrder'),
            value: t('terms.rows.maxOrderValue', { pct: formatBps(details.maxOrderNotionalBps) }),
          },
        ]
      : []),
    {
      label: t('terms.rows.performanceFee'),
      value: formatBps(details.performanceFeeBps),
      note: t('terms.rows.performanceFeeNote'),
    },
    { label: t('terms.rows.entryFee'), value: formatBps(details.entryFeeBps), note: t('terms.rows.entryFeeNote') },
    ...(details.platformEntryFeePpm > 0
      ? [{ label: t('terms.rows.platformFee'), value: formatPpm(details.platformEntryFeePpm) }]
      : []),
    ...(strict && details.features.tradeFee && tunables && tunables.platformTradeFeeBps > 0
      ? [
          {
            label: t('terms.rows.tradeFee'),
            value: t('terms.rows.tradeFeeMarket', { fee: formatBps(tunables.platformTradeFeeBps) }),
          },
        ]
      : []),
    ...(withdrawalFee !== null
      ? [{ label: t('terms.rows.closeFee'), value: formatBps(withdrawalFee), note: t('terms.rows.closeFeeNote') }]
      : []),
    {
      label: t('terms.rows.leaderShare'),
      value: t('terms.rows.leaderShareValue', { pct: formatBps(details.minLeaderShareBps) }),
    },
    drawdownStopOff(details.maxDrawdownBps)
      ? { label: t('terms.rows.drawdown'), value: t('terms.rows.drawdownOff') }
      : {
          label: t('terms.rows.drawdown'),
          value: formatBps(details.maxDrawdownBps),
          note: t('terms.rows.drawdownNote'),
        },
    {
      label: t('terms.rows.lockup'),
      value: details.lockupSeconds > 0 ? formatDuration(details.lockupSeconds) : t('terms.rows.lockupNone'),
    },
    ...(details.liquidityBufferBps > 0
      ? [
          {
            label: t('terms.rows.buffer'),
            value: formatBps(details.liquidityBufferBps),
            note: t('terms.rows.bufferNote'),
          },
        ]
      : []),
    { label: t('terms.rows.payout'), value: t('terms.rows.payoutValue') },
  ];

  return (
    <table className={styles.terms}>
      <tbody>
        {rows.map((row) => (
          <tr key={row.label}>
            <th scope="row">{row.label}</th>
            <td>
              {row.value}
              {row.note ? <small>{row.note}</small> : null}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
};

/**
 * Section 01's panel: the largest public vault's terms, live (else the largest live vault of any kind). With no vault
 * yet it says so and points to the create form; nothing is made up in its place.
 */
const VaultTerms: React.FC<{ vault: VaultStats | null; loading: boolean }> = ({ vault, loading }) => {
  const t = useTranslations('Landing');
  const verified = chain.id === MAINNET ? deployments[MAINNET]?.implementation : undefined;

  if (!vault) {
    return (
      <div className={styles.panel}>
        <div className={styles.panelBody}>
          <p className={styles.panelNote}>
            {loading ? (
              t('terms.loading')
            ) : (
              <>
                {t('terms.none')} <Link href="/create">{t('terms.create')}</Link>
              </>
            )}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.panel}>
      <div className={styles.panelHead}>
        <h3>{vault.name}</h3>
        <span className={styles.tag}>{t(vault.mode === 'public' ? 'mode.strictLong' : 'mode.agentLong')}</span>
        <span className={styles.meta}>{t('terms.leader', { address: shortAddress(vault.leader) })}</span>
        <span className={styles.right}>
          {verified ? (
            <a
              className={styles.liveTag}
              href={sourcifyUrl(verified)}
              target="_blank"
              rel="noreferrer"
            >
              {t('terms.sourcify')}
            </a>
          ) : null}
          <Link
            className={styles.liveTag}
            href={`/vault/${vault.address}`}
          >
            {t('terms.open')}
          </Link>
        </span>
      </div>
      <div className={styles.panelBody}>
        <TermsTable address={vault.address} />
      </div>
    </div>
  );
};

export default VaultTerms;
