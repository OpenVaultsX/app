'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import type { Abi, Address } from 'viem';
import { useAccount, useReadContract } from 'wagmi';

import { vaultFactoryAbi } from '@/lib/contracts';
import { factoryConstants as F } from '@/lib/contracts/generated/constants';
import { usePlatformTunables, type PlatformTunables } from '@/lib/hooks/usePlatformTunables';
import { sameAddress } from '@/lib/utils/address';
import { formatBps, formatDuration, formatUsd } from '@/lib/utils/format';
import Card from '@/ui/Card/Card';

import AdminRow from './AdminRow';
import OwnerBadge from './OwnerBadge';
import { inRange, parseUsdc, toBps, toOnOff, toWhole, type Send } from './admin';
import styles from './AdminPanel.module.scss';

const DAY = 86_400;

/**
 * VaultFactory.tunables(): the platform parameters every vault reads live, existing vaults included. The owner may
 * change each within the bounds written in VaultFactory (MIN_* / MAX_*); a value outside them is refused here before
 * the contract would revert.
 */
const TunablesCard: React.FC<{ factory: Address; send: Send; pending: boolean }> = ({ factory, send, pending }) => {
  const t = useTranslations('Admin');
  const { address: user } = useAccount();
  const owner = useReadContract({ address: factory, abi: vaultFactoryAbi, functionName: 'owner' });
  const isOwner = sameAddress(user, owner.data);
  const tunables = usePlatformTunables();

  // setTunables takes the whole struct: the current values with one field replaced.
  const setTunable = (key: keyof PlatformTunables, value: number | bigint | boolean | null) => {
    if (value === null || !tunables) return null;
    const next = { ...tunables, [key]: value };
    // The number fields are uint16 or uint32: viem takes them as numbers.
    return send(factory, vaultFactoryAbi as Abi, 'setTunables', [
      { ...next, minWithdrawal: Number(next.minWithdrawal) },
    ]);
  };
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
        'closeSlippageCapBps',
        tunables && formatBps(tunables.closeSlippageCapBps),
        [formatBps(Number(F.MIN_CLOSE_SLIPPAGE_CAP_BPS)), formatBps(Number(F.MAX_CLOSE_SLIPPAGE_CAP_BPS))],
        '3%',
        (input) => inRange(toBps(input), Number(F.MIN_CLOSE_SLIPPAGE_CAP_BPS), Number(F.MAX_CLOSE_SLIPPAGE_CAP_BPS)),
      )}
      {row(
        'closeRetryDelay',
        tunables && formatDuration(tunables.closeRetryDelay),
        [formatDuration(Number(F.MIN_CLOSE_RETRY_DELAY)), formatDuration(Number(F.MAX_CLOSE_RETRY_DELAY))],
        '30',
        (input) => inRange(toWhole(input), Number(F.MIN_CLOSE_RETRY_DELAY), Number(F.MAX_CLOSE_RETRY_DELAY)),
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
      {row(
        'chargeLimitOrders',
        tunables && t(tunables.chargeLimitOrders ? 'tunables.on' : 'tunables.off'),
        [t('tunables.off'), t('tunables.on')],
        'off',
        toOnOff,
      )}
    </Card>
  );
};

export default TunablesCard;
