'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { useQueueOwed } from '@/lib/hooks/useQueueOwed';
import type { VaultContract } from '@/lib/vaults/contract';
import { TradingMode } from '@/lib/types/vault';
import { formatUsd, formatUsdValue } from '@/lib/utils/format';
import { GAS_TOPUP_HYPE } from '@/lib/vaults/leader';
import Button from '@/ui/Button/Button';
import Card from '@/ui/Card/Card';
import Confirm from '@/ui/Confirm/Confirm';
import Input from '@/ui/Input/Input';

import styles from './LeaderPanel.module.scss';
import { useLeaderPanel } from './useLeaderPanel';

type Props = { vault: Address; details: VaultContract };

/**
 * The leader's money controls, in the vault's Settings: where the vault's USDC is (Hyperliquid margin, the HyperEVM
 * buffer) and, under Advanced, the moves the contract lets the leader make by hand (pre-fund the buffer, perp and
 * spot, gas HYPE). Deposits and withdrawals move USDC by themselves, and a withdrawal's own ticket asks for gas HYPE
 * when the account runs short (Ticket/GasNotice), so nothing here needs attention day to day. The API key has its own
 * panel (ApiKeyPanel). What the vault counts in its value is left to the leader's own account management.
 */
const LeaderPanel: React.FC<Props> = ({ vault, details }) => {
  const t = useTranslations('LeaderPanel');
  const vm = useLeaderPanel({ vault, details });
  const queueOwed = useQueueOwed(vault, !details.state.emergency);
  const { state } = details;

  return (
    <Card title={t('title')}>
      {!state.activated && state.mode === TradingMode.Agent ? (
        <div className={styles.block}>
          <p className={styles.note}>{t('activateNote')}</p>
          <Button
            loading={vm.pending}
            onClick={vm.activate}
          >
            {t('activate')}
          </Button>
        </div>
      ) : null}

      <div className={styles.block}>
        <p className={styles.note}>{t('moneyWhy')}</p>
        <table className={styles.places}>
          <tbody>
            <tr>
              <th>{t('onCore')}</th>
              <td>
                {vm.account ? formatUsdValue(vm.account.accountValue) : '—'}
                <small>
                  {vm.account ? t('onCoreFree', { free: formatUsdValue(vm.account.withdrawable) }) : t('onCoreNote')}
                </small>
              </td>
              <td />
            </tr>
            <tr>
              <th>{t('onEvm')}</th>
              <td>
                {formatUsd(state.idleAssets)}
                <small>{t('onEvmNote')}</small>
              </td>
              <td>
                {state.idleAssets > 0n ? (
                  <Button
                    size="small"
                    theme="secondary"
                    disabled={vm.locked}
                    loading={vm.pending}
                    onClick={vm.deployToCore}
                  >
                    {t('toCore')}
                  </Button>
                ) : null}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <details className={styles.advanced}>
        <summary>{t('advanced')}</summary>
        <div className={styles.block}>
          <h3 className={styles.heading}>{t('back')}</h3>
          <p className={styles.note}>{t('backNote')}</p>
          <div className={styles.inline}>
            <Input
              id="leader-back"
              type="number"
              placeholder="0.00"
              suffix="USDC"
              value={vm.backAmount}
              onChange={(event) => vm.setBackAmount(event.target.value)}
            />
            <Confirm
              title={t('confirm.toEvm.title')}
              points={t.raw('confirm.toEvm.points') as string[]}
              confirmLabel={t('confirm.toEvm.ok')}
              cancelLabel={t('confirm.cancel')}
              tone="default"
              onConfirm={vm.withdrawFromCore}
              trigger={(open) => (
                <Button
                  theme="secondary"
                  disabled={vm.backValue === 0n || vm.locked}
                  loading={vm.pending}
                  onClick={open}
                >
                  {t('toEvm')}
                </Button>
              )}
            />
          </div>
        </div>
        <div className={styles.block}>
          <h3 className={styles.heading}>{t('spot')}</h3>
          <p className={styles.note}>
            {t('spotNote')}
            {vm.spotUsdc !== undefined ? ` ${t('spotNow', { amount: formatUsdValue(vm.spotUsdc) })}` : null}
          </p>
          {queueOwed ? <p className={styles.note}>{t('queueOwed')}</p> : null}
          <div className={styles.inline}>
            <Input
              id="leader-spot"
              type="number"
              placeholder="0.00"
              suffix="USDC"
              value={vm.spotAmount}
              onChange={(event) => vm.setSpotAmount(event.target.value)}
            />
            <div className={styles.pair}>
              <Button
                theme="secondary"
                disabled={vm.spotValue === 0n || vm.locked}
                loading={vm.pending}
                onClick={() => vm.moveUsdc(false)}
              >
                {t('toSpot')}
              </Button>
              <Button
                theme="secondary"
                disabled={vm.spotValue === 0n || vm.locked}
                loading={vm.pending}
                onClick={() => vm.moveUsdc(true)}
              >
                {t('toPerp')}
              </Button>
            </div>
          </div>
        </div>
        <div className={styles.block}>
          <h3 className={styles.heading}>{t('fundGas')}</h3>
          <p className={styles.note}>{t('gasHint')}</p>
          <div className={styles.inline}>
            <Input
              id="leader-gas"
              type="number"
              placeholder={String(GAS_TOPUP_HYPE)}
              suffix="HYPE"
              value={vm.gasAmount}
              onChange={(event) => vm.setGasAmount(event.target.value)}
            />
            <Confirm
              title={t('confirm.fundGas.title', { amount: vm.gasAmount })}
              points={t.raw('confirm.fundGas.points') as string[]}
              confirmLabel={t('confirm.fundGas.ok')}
              cancelLabel={t('confirm.cancel')}
              onConfirm={vm.fundCoreGas}
              trigger={(open) => (
                <Button
                  theme="secondary"
                  disabled={vm.gasValue === 0n || vm.pending}
                  loading={vm.pending}
                  onClick={open}
                >
                  {t('fundGas')}
                </Button>
              )}
            />
          </div>
        </div>
      </details>

      {vm.error ? <p className={styles.error}>{vm.error}</p> : null}
    </Card>
  );
};

export default LeaderPanel;
