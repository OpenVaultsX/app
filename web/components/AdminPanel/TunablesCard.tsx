'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { factoryConstants as F } from '@/lib/contracts/generated/constants';
import type { PlatformTunables } from '@/lib/hooks/usePlatformTunables';
import { DAY } from '@/lib/math/thresholds';
import { formatBps, formatDuration, formatUsd } from '@/lib/utils/format';
import Card from '@/ui/Card/Card';

import AdminRow from './AdminRow';
import OwnerBadge from './OwnerBadge';
import { inRange, parseUsdc, toBps, toWhole, type Send } from './admin';
import styles from './AdminPanel.module.scss';
import { useTunablesCard } from './useTunablesCard';

/**
 * VaultFactory.tunables(): the platform parameters every vault reads live, existing vaults included. The owner may
 * change each within the bounds written in VaultFactory (MIN_* / MAX_*); a value outside them is refused here before
 * the contract would revert.
 */
const TunablesCard: React.FC<{ factory: Address; send: Send; pending: boolean }> = ({ factory, send, pending }) => {
  const t = useTranslations('Admin');
  const { isOwner, tunables, setTunable } = useTunablesCard(factory, send);

  const row = (
    key: keyof PlatformTunables,
    current: string | undefined,
    range: [string, string],
    placeholder: string,
    parse: (input: string) => number | bigint | boolean | null,
  ) => (
    <AdminRow
      key={key}
      label={t(`tunables.${key}`)}
      hint={t('tunables.range', { min: range[0], max: range[1] })}
      current={current ?? '—'}
      canEdit={isOwner && Boolean(tunables)}
      pending={pending}
      edit={{ placeholder, save: (input) => setTunable(key, parse(input)) }}
    />
  );

  return (
    <Card
      title={t('tunables.title')}
      actions={<OwnerBadge isOwner={isOwner} />}
    >
      <p className={styles.note}>{t('tunables.note')}</p>
      {row(
        'minWithdrawal',
        tunables && formatUsd(tunables.minWithdrawal),
        [formatUsd(F.MIN_MIN_WITHDRAWAL), formatUsd(F.MAX_MIN_WITHDRAWAL)],
        '10',
        (input) => inRange(parseUsdc(input), F.MIN_MIN_WITHDRAWAL, F.MAX_MIN_WITHDRAWAL),
      )}
      {row(
        'takerFeeBps',
        tunables && formatBps(tunables.takerFeeBps),
        [formatBps(0), formatBps(Number(F.MAX_TAKER_FEE_BPS))],
        '0.05%',
        (input) => inRange(toBps(input), 0, Number(F.MAX_TAKER_FEE_BPS)),
      )}
      {row(
        'maxTraderTtl',
        tunables && formatDuration(tunables.maxTraderTtl),
        [formatDuration(Number(F.MIN_MAX_TRADER_TTL)), formatDuration(Number(F.MAX_MAX_TRADER_TTL))],
        '180',
        (input) => {
          const days = toWhole(input);
          return inRange(days === null ? null : days * DAY, Number(F.MIN_MAX_TRADER_TTL), Number(F.MAX_MAX_TRADER_TTL));
        },
      )}
      {row(
        'coreCreditBlocks',
        tunables && String(tunables.coreCreditBlocks),
        [String(F.MIN_CORE_CREDIT_BLOCKS), String(F.MAX_CORE_CREDIT_BLOCKS)],
        '10',
        (input) => inRange(toWhole(input), Number(F.MIN_CORE_CREDIT_BLOCKS), Number(F.MAX_CORE_CREDIT_BLOCKS)),
      )}
      {row(
        'platformTradeFeeBps',
        tunables && formatBps(tunables.platformTradeFeeBps),
        [formatBps(0), formatBps(Number(F.MAX_PLATFORM_TRADE_FEE_BPS))],
        '0.01%',
        (input) => inRange(toBps(input), 0, Number(F.MAX_PLATFORM_TRADE_FEE_BPS)),
      )}
    </Card>
  );
};

export default TunablesCard;
