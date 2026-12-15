'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import { factoryConstants as F } from '@/lib/contracts/generated/constants';
import { formatBps, formatUsd } from '@/lib/utils/format';

import AdminRow from './AdminRow';
import { parseUsdc, toBps, type Limits } from './admin';
import type { FactorySettings } from './useFactorySettings';

type Props = {
  limits: Limits;
  caps: FactorySettings['caps'];
  canEdit: boolean;
  pending: boolean;
  /** Writes the whole limits struct with one field replaced; null if the value is invalid. */
  setLimit: (key: keyof Limits, value: number | bigint | null) => Promise<unknown> | null;
};

/** The bounds every new vault's terms must fall within (VaultFactory.setLimits). */
const FactoryLimits: React.FC<Props> = ({ limits, caps, canEdit, pending, setLimit }) => {
  const t = useTranslations('Admin');
  return (
    <>
      <AdminRow
        label={t('maxPerformanceFee')}
        hint={t('cap', { cap: formatBps(caps.performance) })}
        current={formatBps(limits.maxPerformanceFeeBps)}
        canEdit={canEdit}
        pending={pending}
        edit={{ placeholder: '30%', save: (i) => setLimit('maxPerformanceFeeBps', toBps(i)) }}
      />
      <AdminRow
        label={t('maxEntryFee')}
        hint={t('cap', { cap: formatBps(caps.entry) })}
        current={formatBps(limits.maxEntryFeeBps)}
        canEdit={canEdit}
        pending={pending}
        edit={{ placeholder: '1%', save: (i) => setLimit('maxEntryFeeBps', toBps(i)) }}
      />
      <AdminRow
        label={t('maxCloseFee')}
        hint={t('cap', { cap: formatBps(caps.close) })}
        current={formatBps(limits.maxCloseFeeBps)}
        canEdit={canEdit}
        pending={pending}
        edit={{ placeholder: '0.5%', save: (i) => setLimit('maxCloseFeeBps', toBps(i)) }}
      />
      <AdminRow
        label={t('maxCloseSlippage')}
        hint={t('range', { floor: formatBps(Number(F.MIN_CLOSE_SLIPPAGE_BPS)), cap: formatBps(caps.slippage) })}
        current={formatBps(limits.maxCloseSlippageBps)}
        canEdit={canEdit}
        pending={pending}
        edit={{ placeholder: '5%', save: (i) => setLimit('maxCloseSlippageBps', toBps(i)) }}
      />
      <AdminRow
        label={t('maxPriceBand')}
        hint={t('cap', { cap: formatBps(caps.band) })}
        current={formatBps(limits.maxPriceBandBps)}
        canEdit={canEdit}
        pending={pending}
        edit={{ placeholder: '5%', save: (i) => setLimit('maxPriceBandBps', toBps(i)) }}
      />
      <AdminRow
        label={t('minLeaderShare')}
        hint={t('minLeaderShareHint', { leaderCap: formatBps(Number(F.MAX_MIN_LEADER_SHARE_BPS)) })}
        current={formatBps(limits.minLeaderShareBps)}
        canEdit={canEdit}
        pending={pending}
        edit={{ placeholder: '5%', save: (i) => setLimit('minLeaderShareBps', toBps(i)) }}
      />
      <AdminRow
        label={t('minSeed')}
        hint={t('minSeedHint', { floor: formatUsd(caps.seed) })}
        current={formatUsd(limits.minSeed)}
        canEdit={canEdit}
        pending={pending}
        edit={{ placeholder: '100', save: (i) => setLimit('minSeed', parseUsdc(i)) }}
      />
    </>
  );
};

export default FactoryLimits;
