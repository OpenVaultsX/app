'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { zeroAddress, type Address } from 'viem';
import { useAccount } from 'wagmi';

import VaultCard from '@/components/Discover/VaultCard';
import { vaultConstants } from '@/lib/contracts/generated/constants';
import { EXPOSURE_NONE_X, TradingMode, type CreateVaultFormValues } from '@/lib/types/vault';
import { usePlatformTunables } from '@/lib/hooks/usePlatformTunables';
import { formatBps, formatDuration, shortAddress } from '@/lib/utils/format';
import type { VaultStats } from '@/lib/vaults/stats';

import styles from './CreateVaultForm.module.scss';

type Props = {
  values: CreateVaultFormValues;
  shortLabel: (asset: number) => string;
  /** VaultFactory.platformFeeShareBps as a fraction; null until read. */
  platformShare: number | null;
  /** Owner of the referral code typed, once the router confirmed it; null for none. */
  referrer?: Address | null;
};

/** A vault that does not exist yet, as cards show it: no record, the seed as its size and the leader's stake. */
export function draftStats(
  values: CreateVaultFormValues,
  leader: Address,
  shortLabel: (a: number) => string,
): VaultStats {
  const strict = values.mode === TradingMode.Strict;
  const seed = Number.isFinite(values.seedUsdc) ? values.seedUsdc : 0;
  return {
    address: zeroAddress,
    name: values.name.trim() || 'Your vault',
    leader,
    mode: strict ? 'public' : 'api',
    stopped: false,
    depositsClosed: false,
    depositState: 'open',
    depositReason: null,
    tvl: seed,
    sharePrice: 1,
    month: null,
    sinceLaunch: null,
    maxDrawdown: null,
    createdAt: null,
    ageDays: 0,
    leaderStake: 1,
    leaderStakeUsd: seed,
    depositors: 0,
    inProfit: null,
    medianResult: null,
    feeBps: Math.round(values.performanceFeePct * 100),
    lockupSeconds: values.lockupHours * 3600,
    markets: strict ? values.markets.map(shortLabel) : null,
    exposureCapBps: strict ? Math.round(values.maxExposureX * 10_000) : null,
    history: [],
    flowDay: null,
    profile: null,
  };
}

/** The live preview: the vault's card as depositors will see it, and the terms the contract will hold it to. */
const CreatePreview: React.FC<Props> = ({ values, shortLabel, platformShare, referrer = null }) => {
  const t = useTranslations('CreateVault');
  const { address } = useAccount();
  const strict = values.mode === TradingMode.Strict;
  // The platform's trading fee a public vault's market orders will pay (a live platform setting).
  const tunables = usePlatformTunables();
  const pct = (value: number) => `${Number.isFinite(value) ? +value.toFixed(2) : 0}%`;
  const rows: [string, string, string?][] = [
    [
      t('terms.mode'),
      strict ? t('modePublic') : t('modeFriends'),
      strict ? t('modePublicLine', { max: Number(vaultConstants.MAX_ACTIVE) }) : t('modeApiLine'),
    ],
    ...(strict
      ? ([
          [t('terms.markets'), values.markets.map(shortLabel).join(', ') || '—'],
          [
            t('exposure'),
            values.maxExposureX >= EXPOSURE_NONE_X ? t('exposureNone') : t('exposureValue', { x: values.maxExposureX }),
          ],
          [t('priceBand'), t('terms.band', { pct: pct(values.priceBandPct) })],
          [t('maxOrder'), t('terms.order', { pct: pct(values.maxOrderNotionalPct) })],
        ] as [string, string][])
      : []),
    [t('drawdown'), values.maxDrawdownPct >= 100 ? t('terms.off') : `−${pct(values.maxDrawdownPct)}`],
    [t('lockup'), values.lockupHours ? formatDuration(values.lockupHours * 3600) : t('terms.none')],
    [
      t('feeLabel'),
      pct(values.performanceFeePct),
      platformShare !== null ? t('terms.platform', { pct: pct(platformShare * 100) }) : undefined,
    ],
    [t('entryFee'), pct(values.entryFeePct)],
    ...(strict && tunables
      ? ([
          [
            t('terms.tradeFee'),
            t(tunables.chargeLimitOrders ? 'terms.tradeFeeAll' : 'terms.tradeFeeMarket', {
              fee: formatBps(tunables.platformTradeFeeBps),
            }),
            t('terms.tradeFeeNote'),
          ],
        ] as [string, string, string][])
      : []),
    [t('closeFee'), pct(values.closeFeePct)],
    [t('minLeaderShare'), pct(values.minLeaderSharePct)],
    [t('liquidityBuffer'), pct(values.liquidityBufferPct)],
    ...(values.referralCode && referrer
      ? ([[t('terms.referral'), values.referralCode, t('terms.referralNote', { owner: shortAddress(referrer) })]] as [
          string,
          string,
          string,
        ][])
      : []),
  ];

  return (
    <aside className={styles.preview}>
      <p className={styles.previewLabel}>{t('previewLabel')}</p>
      <VaultCard
        vault={draftStats(values, address ?? zeroAddress, shortLabel)}
        look="leader"
        preview
      />
      <section className={styles.summary}>
        <h3 className={styles.label}>{t('terms.title')}</h3>
        <table className={styles.terms}>
          <tbody>
            {rows.map(([k, v, note]) => (
              <tr key={k}>
                <th>{k}</th>
                <td>
                  {v}
                  {note ? <small>{note}</small> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className={styles.note}>{t('terms.fixed')}</p>
      </section>
    </aside>
  );
};

export default CreatePreview;
