'use client';

import React, { useState } from 'react';
import { useTranslations } from 'next-intl';
import { isAddress, type Address } from 'viem';

import type { VaultDetails } from '@/lib/hooks/useVault';
import { useStopArgs } from '@/lib/hooks/useStopArgs';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import { TradingMode } from '@/lib/types/vault';
import { formatUsd, parseAmount, USDC_DECIMALS } from '@/lib/utils/format';
import Button from '@/ui/Button/Button';
import Confirm from '@/ui/Confirm/Confirm';
import Card from '@/ui/Card/Card';
import Input from '@/ui/Input/Input';

import styles from './LeaderPanel.module.scss';

type Props = { vault: Address; details: VaultDetails };

/**
 * Controls only the vault's leader sees, in the vault's Settings: activation, moving USDC between HyperEVM and
 * HyperCore and tracked assets. The API key has its own panel on the vault page (ApiKeyPanel).
 */
const LeaderPanel: React.FC<Props> = ({ vault, details }) => {
  const t = useTranslations('LeaderPanel');
  const actions = useVaultActions(vault);
  const stop = useStopArgs(vault);
  const { state } = details;
  const [withdrawAmount, setWithdrawAmount] = useState('');
  const [gasAmount, setGasAmount] = useState('');
  const [dex, setDex] = useState('');
  const [coreVault, setCoreVault] = useState('');

  const withdrawValue = parseAmount(withdrawAmount, USDC_DECIMALS);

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
        <h3 className={styles.heading}>{t('funds')}</h3>
        <p className={styles.note}>{t('fundsNote', { idle: formatUsd(state.idleAssets) })}</p>
        {state.idleAssets > 0n ? (
          <Button
            theme="secondary"
            disabled={actions.pending || state.emergency || !state.activated}
            loading={actions.pending}
            onClick={() => actions.deployToCore()}
          >
            {t('toCoreAll', { amount: formatUsd(state.idleAssets) })}
          </Button>
        ) : null}
        <div className={styles.inline}>
          <Input
            id="withdraw"
            type="number"
            placeholder="0.00"
            suffix="USDC"
            value={withdrawAmount}
            onChange={(event) => setWithdrawAmount(event.target.value)}
          />
          <Confirm
            title={t('confirm.toEvm.title')}
            points={t.raw('confirm.toEvm.points') as string[]}
            confirmLabel={t('confirm.toEvm.ok')}
            cancelLabel={t('confirm.cancel')}
            tone="default"
            onConfirm={() => actions.withdrawFromCore(withdrawValue).then(() => setWithdrawAmount(''))}
            trigger={(open) => (
              <Button
                theme="secondary"
                disabled={withdrawValue === 0n}
                loading={actions.pending}
                onClick={open}
              >
                {t('toEvm')}
              </Button>
            )}
          />
        </div>
        <div className={styles.inline}>
          <Input
            id="gas"
            type="number"
            placeholder="0.05"
            suffix="HYPE"
            value={gasAmount}
            onChange={(event) => setGasAmount(event.target.value)}
            hint={t('gasHint')}
          />
          <Confirm
            title={t('confirm.fundGas.title', { amount: gasAmount })}
            points={t.raw('confirm.fundGas.points') as string[]}
            confirmLabel={t('confirm.fundGas.ok')}
            cancelLabel={t('confirm.cancel')}
            onConfirm={() =>
              actions.fundCoreGas(parseAmount(gasAmount, 18)).then((receipt) => {
                if (receipt) setGasAmount('');
              })
            }
            trigger={(open) => (
              <Button
                theme="secondary"
                disabled={parseAmount(gasAmount, 18) === 0n}
                loading={actions.pending}
                onClick={open}
              >
                {t('fundGas')}
              </Button>
            )}
          />
        </div>
      </div>

      <div className={styles.block}>
        <h3 className={styles.heading}>{t('coreVaults')}</h3>
        <p className={styles.note}>{t('coreVaultsNote')}</p>
        <div className={styles.inline}>
          <Input
            id="coreVault"
            placeholder="0x…"
            value={coreVault}
            onChange={(event) => setCoreVault(event.target.value)}
          />
          <Confirm
            title={t('confirm.trackVault.title')}
            points={t.raw('confirm.trackVault.points') as string[]}
            confirmLabel={t('confirm.trackVault.ok')}
            cancelLabel={t('confirm.cancel')}
            tone="default"
            onConfirm={() => actions.trackCoreVault(coreVault as Address).then(() => setCoreVault(''))}
            trigger={(open) => (
              <Button
                theme="secondary"
                disabled={!isAddress(coreVault)}
                loading={actions.pending}
                onClick={open}
              >
                {t('trackVault')}
              </Button>
            )}
          />
        </div>
      </div>

      <div className={styles.block}>
        <h3 className={styles.heading}>{t('dexes')}</h3>
        <p className={styles.note}>{t('dexesNote')}</p>
        <div className={styles.inline}>
          <Input
            id="dex"
            type="number"
            placeholder="1"
            value={dex}
            onChange={(event) => setDex(event.target.value)}
          />
          <Confirm
            title={t('confirm.addDex.title')}
            points={t.raw('confirm.addDex.points') as string[]}
            confirmLabel={t('confirm.addDex.ok')}
            cancelLabel={t('confirm.cancel')}
            tone="default"
            onConfirm={() => actions.addPerpDex(Number(dex)).then(() => setDex(''))}
            trigger={(open) => (
              <Button
                theme="secondary"
                disabled={!dex}
                loading={actions.pending}
                onClick={open}
              >
                {t('addDex')}
              </Button>
            )}
          />
        </div>
      </div>

      {!state.emergency ? (
        <div className={styles.block}>
          <h3 className={styles.heading}>{t('close')}</h3>
          <p className={styles.note}>{t('closeNote')}</p>
          <Confirm
            title={t('confirm.close.title')}
            points={t.raw('confirm.close.points') as string[]}
            confirmLabel={t('closeConfirm')}
            cancelLabel={t('keepOpen')}
            tone="danger"
            onConfirm={() => actions.triggerEmergency(0n, stop)}
            trigger={(open) => (
              <Button
                theme="danger"
                loading={actions.pending}
                onClick={open}
              >
                {t('closeVault')}
              </Button>
            )}
          />
        </div>
      ) : null}

      {actions.error ? <p className={styles.error}>{actions.error}</p> : null}
    </Card>
  );
};

export default LeaderPanel;
