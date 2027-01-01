'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { zeroAddress } from 'viem';

import { shortAddress } from '@/lib/utils/format';
import Button from '@/ui/Button/Button';
import InfoTip from '@/ui/InfoTip/InfoTip';

import type { StudioProps } from './Studio';
import { useBuilderCard } from './useBuilderCard';
import styles from './Studio.module.scss';

/** A builder fee rate in tenths of a basis point (HyperCore's unit) as a percentage of the order's notional. */
const builderRate = (rate: number) => `${rate / 1000}%`;

/**
 * The builder fee the vault's HyperCore account approves (OpenVault.builder, builderMaxFeeRate) against the factory's
 * current one. Anyone can pass on a change that does not raise the rate; a raise needs the leader, so the button is
 * here. The factory caps the rate at MAX_BUILDER_FEE_RATE.
 */
const BuilderCard: React.FC<{ vault: StudioProps['vault']; strict: boolean; stopped: boolean }> = ({
  vault,
  strict,
  stopped,
}) => {
  const t = useTranslations('Studio');
  const vm = useBuilderCard(vault);

  return (
    <section className={styles.card}>
      <header>
        <h3>
          {t('builder.title')}{' '}
          <InfoTip label={t('builder.about')}>
            {strict ? t('builder.strictNote') : t('builder.apiNote')}{' '}
            {vm.capRate !== undefined ? t('builder.capNote', { cap: builderRate(Number(vm.capRate)) }) : null}
          </InfoTip>
        </h3>
      </header>
      <div className={styles.cb}>
        <table className={styles.kvt}>
          <tbody>
            <tr>
              <th>{t('builder.vault')}</th>
              <td>
                {vm.builder === undefined || vm.rate === undefined
                  ? '—'
                  : vm.builder === zeroAddress
                    ? t('builder.none')
                    : t('builder.value', { address: shortAddress(vm.builder), rate: builderRate(Number(vm.rate)) })}
              </td>
            </tr>
            {vm.platform ? (
              <tr>
                <th>{t('builder.platform')}</th>
                <td>
                  {t('builder.value', {
                    address: shortAddress(vm.platform.builder),
                    rate: builderRate(Number(vm.platform.rate)),
                  })}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
        {vm.platform && !stopped ? (
          <Button
            size="small"
            theme="secondary"
            loading={vm.pending}
            onClick={vm.approve}
          >
            {vm.raise ? t('builder.approveRaise') : t('builder.approve')}
          </Button>
        ) : null}
        {vm.error ? <p className={styles.error}>{vm.error}</p> : null}
      </div>
    </section>
  );
};

export default BuilderCard;
