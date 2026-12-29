'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { formatEther, isAddress, zeroAddress, type Abi, type Address } from 'viem';
import { useAccount } from 'wagmi';

import { vaultFactoryAbi } from '@/lib/contracts';
import { factoryConstants as F } from '@/lib/contracts/generated/constants';
import { TradingMode } from '@/lib/types/vault';
import { sameAddress } from '@/lib/utils/address';
import { formatBps, formatPpm, shortAddress } from '@/lib/utils/format';
import Badge from '@/ui/Badge/Badge';
import Button from '@/ui/Button/Button';
import Card from '@/ui/Card/Card';

import AdminRow from './AdminRow';
import FactoryLimits from './FactoryLimits';
import OwnerBadge from './OwnerBadge';
import PauseSwitch from './PauseSwitch';
import { parseBuilder, parseHype, withBps, withPpm, type Limits, type Send } from './admin';
import { useFactorySettings } from './useFactorySettings';

import styles from './AdminPanel.module.scss';

/** VaultFactory: vault creation and modes, platform fees, builder, fee router and the limits on vault terms. */
const FactoryCard: React.FC<{ factory: Address; send: Send; pending: boolean }> = ({ factory, send, pending }) => {
  const t = useTranslations('Admin');
  const { address: user } = useAccount();
  const s = useFactorySettings(factory);
  const isOwner = sameAddress(user, s.owner);

  const factoryCall = (functionName: string, args: unknown[]) =>
    send(factory, vaultFactoryAbi as Abi, functionName, args);
  const setLimit = (key: keyof Limits, value: number | bigint | null) =>
    value === null || !s.limits ? null : factoryCall('setLimits', [{ ...s.limits, [key]: value }]);

  return (
    <Card
      title={t('factoryTitle')}
      actions={<OwnerBadge isOwner={isOwner} />}
    >
      <p className={styles.note}>
        {t('factoryNote', { address: shortAddress(factory), count: Number(s.vaultCount) })}{' '}
        {t('ownerIs', { owner: shortAddress(s.owner) })}
        {s.pendingOwner !== zeroAddress ? ` ${t('pendingOwner', { owner: shortAddress(s.pendingOwner) })}` : ''}
      </p>

      <div className={styles.switches}>
        <PauseSwitch
          label={t('creation')}
          paused={s.paused}
          confirmTitle={t('confirm.pauseCreation.title')}
          confirmPoints={t.raw('confirm.pauseCreation.points') as string[]}
          canEdit={isOwner}
          pending={pending}
          onChange={(paused) => factoryCall('setCreationPaused', [paused])}
        />
        {(
          [
            [TradingMode.Agent, s.agentOn, t('modeAgent')],
            [TradingMode.Strict, s.strictOn, t('modeStrict')],
          ] as const
        ).map(([mode, on, label]) => (
          <div
            key={mode}
            className={styles.switch}
          >
            <span>{label}</span>
            <Badge tone={on ? 'accent' : 'danger'}>{on ? t('enabled') : t('disabled')}</Badge>
            <Button
              size="small"
              theme="secondary"
              disabled={!isOwner}
              loading={pending}
              onClick={() => factoryCall('setModeEnabled', [mode, !on])}
            >
              {on ? t('disable') : t('enable')}
            </Button>
          </div>
        ))}
      </div>

      <h3 className={styles.group}>{t('platformFees')}</h3>
      <AdminRow
        label={t('creationFee')}
        hint={t('creationFeeHint')}
        current={`${formatEther(s.creationFee)} HYPE`}
        canEdit={isOwner}
        pending={pending}
        edit={{
          placeholder: '10',
          save: (input) => {
            const fee = parseHype(input);
            return fee === null ? null : factoryCall('setCreationFee', [fee]);
          },
        }}
      />
      <AdminRow
        label={t('minCoreGas')}
        hint={t('minCoreGasHint')}
        current={`${formatEther(s.minCoreGas)} HYPE`}
        canEdit={isOwner}
        pending={pending}
        edit={{
          placeholder: '0.02',
          save: (input) => {
            const amount = parseHype(input);
            return amount === null ? null : factoryCall('setMinCoreGas', [amount]);
          },
        }}
      />
      <AdminRow
        label={t('feeShare')}
        hint={t('feeShareHint', { cap: formatBps(s.caps.feeShare) })}
        current={formatBps(s.feeShare)}
        canEdit={isOwner}
        pending={pending}
        edit={{ placeholder: '20%', save: (i) => withBps(i, (bps) => factoryCall('setPlatformFeeShare', [bps])) }}
      />
      <AdminRow
        label={t('entryFee')}
        hint={t('entryFeeHint', { cap: formatPpm(s.caps.platformEntryPpm) })}
        current={formatPpm(s.entryFeePpm)}
        canEdit={isOwner}
        pending={pending}
        edit={{ placeholder: '0.01%', save: (i) => withPpm(i, (ppm) => factoryCall('setPlatformEntryFee', [ppm])) }}
      />
      <AdminRow
        label={t('builder')}
        hint={t('builderHint', {
          max: Number(F.MAX_BUILDER_FEE_RATE),
          cap: formatBps(Number(F.MAX_BUILDER_FEE_RATE) / 10),
        })}
        current={s.builder === zeroAddress ? t('none') : `${shortAddress(s.builder)}, ${Number(s.builderRate) / 10} bp`}
        canEdit={isOwner}
        pending={pending}
        edit={{
          placeholder: '0x…, 50',
          save: (input) => {
            const builder = parseBuilder(input);
            return builder ? factoryCall('setBuilder', builder) : null;
          },
        }}
      />
      <AdminRow
        label={t('feeRouter')}
        hint={t('feeRouterHint')}
        current={shortAddress(s.router)}
        canEdit={isOwner}
        pending={pending}
        edit={{ placeholder: '0x…', save: (i) => (isAddress(i) ? factoryCall('setFeeRouter', [i]) : null) }}
      />

      <h3 className={styles.group}>{t('limits')}</h3>
      <p className={styles.note}>{t('limitsNote')}</p>
      {s.limits ? (
        <FactoryLimits
          limits={s.limits}
          caps={s.caps}
          canEdit={isOwner}
          pending={pending}
          setLimit={setLimit}
        />
      ) : null}
    </Card>
  );
};

export default FactoryCard;
