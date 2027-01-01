'use client';

import React, { useState } from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import type { VaultContract } from '@/lib/vaults/contract';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import { TradingMode } from '@/lib/types/vault';
import { formatUsd, formatUsdValue, parseAmount, USDC_DECIMALS } from '@/lib/utils/format';
import { GAS_TOPUP_HYPE } from '@/lib/vaults/leader';
import Button from '@/ui/Button/Button';
import Card from '@/ui/Card/Card';
import Confirm from '@/ui/Confirm/Confirm';
import Input from '@/ui/Input/Input';

import styles from './LeaderPanel.module.scss';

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
  const actions = useVaultActions(vault);
  const core = useCoreAccount(vault);
  const { state } = details;
  const [backAmount, setBackAmount] = useState('');
  const [spotAmount, setSpotAmount] = useState('');
  const [gasAmount, setGasAmount] = useState('');

  const backValue = parseAmount(backAmount, USDC_DECIMALS);
  const spotValue = parseAmount(spotAmount, USDC_DECIMALS);
  const gasValue = parseAmount(gasAmount, 18);
  const locked = actions.pending || state.emergency || !state.activated;
  const spotUsdc = core.data?.spot.find((b) => b.coin === 'USDC')?.total;

  return (
    <Card title={t('title')}>
      {!state.activated && state.mode === TradingMode.Agent ? (
        <div className={styles.block}>
          <p className={styles.note}>{t('activateNote')}</p>
          <Button
            loading={actions.pending}
            onClick={() => actions.activate()}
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
                {core.data ? formatUsdValue(core.data.accountValue) : '—'}
                <small>
                  {core.data ? t('onCoreFree', { free: formatUsdValue(core.data.withdrawable) }) : t('onCoreNote')}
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
                    disabled={locked}
                    loading={actions.pending}
                    onClick={() => actions.deployToCore()}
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
              value={backAmount}
              onChange={(event) => setBackAmount(event.target.value)}
            />
            <Confirm
              title={t('confirm.toEvm.title')}
              points={t.raw('confirm.toEvm.points') as string[]}
              confirmLabel={t('confirm.toEvm.ok')}
              cancelLabel={t('confirm.cancel')}
              tone="default"
              onConfirm={() => actions.withdrawFromCore(backValue).then((ok) => ok && setBackAmount(''))}
              trigger={(open) => (
                <Button
                  theme="secondary"
                  disabled={backValue === 0n || locked}
                  loading={actions.pending}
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
            {spotUsdc !== undefined ? ` ${t('spotNow', { amount: formatUsdValue(spotUsdc) })}` : null}
          </p>
          <div className={styles.inline}>
            <Input
              id="leader-spot"
              type="number"
              placeholder="0.00"
              suffix="USDC"
              value={spotAmount}
              onChange={(event) => setSpotAmount(event.target.value)}
            />
            <div className={styles.pair}>
              <Button
                theme="secondary"
                disabled={spotValue === 0n || locked}
                loading={actions.pending}
                onClick={() => actions.moveUsdc(spotValue, false).then((ok) => ok && setSpotAmount(''))}
              >
                {t('toSpot')}
              </Button>
              <Button
                theme="secondary"
                disabled={spotValue === 0n || locked}
                loading={actions.pending}
                onClick={() => actions.moveUsdc(spotValue, true).then((ok) => ok && setSpotAmount(''))}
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
              value={gasAmount}
              onChange={(event) => setGasAmount(event.target.value)}
            />
            <Confirm
              title={t('confirm.fundGas.title', { amount: gasAmount })}
              points={t.raw('confirm.fundGas.points') as string[]}
              confirmLabel={t('confirm.fundGas.ok')}
              cancelLabel={t('confirm.cancel')}
              onConfirm={() => actions.fundCoreGas(gasValue).then((ok) => ok && setGasAmount(''))}
              trigger={(open) => (
                <Button
                  theme="secondary"
                  disabled={gasValue === 0n || actions.pending}
                  loading={actions.pending}
                  onClick={open}
                >
                  {t('fundGas')}
                </Button>
              )}
            />
          </div>
        </div>
      </details>

      {actions.error ? <p className={styles.error}>{actions.error}</p> : null}
    </Card>
  );
};

export default LeaderPanel;
