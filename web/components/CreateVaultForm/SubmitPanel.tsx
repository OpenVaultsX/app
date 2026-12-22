'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { formatEther } from 'viem';
import { useAccount } from 'wagmi';
import type { UseFormReturn } from 'react-hook-form';

import { chain } from '@/lib/config/network';
import FundWallet from '@/components/FundWallet/FundWallet';
import { createVaultSchema, type CreateVaultFormValues } from '@/lib/types/vault';
import { formatUsd } from '@/lib/utils/format';
import Button from '@/ui/Button/Button';

import VaultPreview from './VaultPreview';
import { coreGasWei, hypeAmount, parseUnitsSafe, type Step } from './formMath';
import styles from './CreateVaultForm.module.scss';

type Props = {
  form: UseFormReturn<CreateVaultFormValues>;
  strict: boolean;
  creationFee: bigint | undefined;
  minCoreGas: bigint | undefined;
  /** VaultFactory.platformFeeShareBps; undefined until it loads. */
  platformShare: number | undefined;
  balances: { usdc?: bigint; hype?: bigint };
  step: Step;
  txError: string | null;
  shortLabel: (asset: number) => string;
};

/** The side column: the depositor's preview, what creating costs now, and the submit button with what blocks it. */
const SubmitPanel: React.FC<Props> = ({
  form,
  strict,
  creationFee,
  minCoreGas,
  platformShare,
  balances,
  step,
  txError,
  shortLabel,
}) => {
  const t = useTranslations('CreateVault');
  const { address, chainId } = useAccount();
  const { watch } = form;

  const wrongChain = chainId !== chain.id;
  // What the wallet can pay: the seed in USDC, the creation fee and the vault's gas in HYPE.
  const seedValue = parseUnitsSafe(watch('seedUsdc'));
  const gas = coreGasWei(watch('gasHype'), minCoreGas);
  const hypeNeeded = (creationFee ?? 0n) + gas;
  // What the vault still needs before it can be created, named under the button instead of a dead click.
  const draft = watch();
  const missing = [
    !draft.name?.trim() && t('needName'),
    !draft.symbol?.trim() && t('needSymbol'),
    strict && draft.markets.length === 0 && t('needMarkets'),
  ].filter(Boolean) as string[];
  const incomplete = missing.length > 0 || !createVaultSchema.safeParse(draft).success;
  const shortUsdc = address !== undefined && balances.usdc !== undefined && seedValue > balances.usdc;
  const shortHype = address !== undefined && balances.hype !== undefined && hypeNeeded > balances.hype;

  return (
    <aside className={styles.summary}>
      <VaultPreview
        name={watch('name')}
        performanceFeePct={watch('performanceFeePct')}
        entryFeePct={watch('entryFeePct')}
        closeFeePct={watch('closeFeePct')}
        platformShare={(platformShare ?? 0) / 10_000}
        markets={strict ? watch('markets').map(shortLabel) : null}
        priceBandPct={watch('priceBandPct')}
        lockupHours={watch('lockupHours')}
      />
      <div className={styles.submit}>
        <div className={styles.pay}>
          <span>{t('payNow')}</span>
          <strong>
            {t('payValue', {
              seed: formatUsd(seedValue),
              hype: hypeAmount(hypeNeeded),
            })}
          </strong>
        </div>
        <p className={styles.note}>{t('payHint', { fee: formatEther(creationFee ?? 0n), gas: formatEther(gas) })}</p>
        {shortUsdc ? (
          <div className={styles.error}>
            {t('seedShort', { balance: formatUsd(balances.usdc ?? 0n) })} <FundWallet variant="link" />
          </div>
        ) : null}
        {shortHype ? (
          <div className={styles.error}>
            {t('hypeShort', {
              balance: hypeAmount(balances.hype ?? 0n),
              need: hypeAmount(hypeNeeded),
            })}{' '}
            <FundWallet variant="link" />
          </div>
        ) : null}
        {txError ? <p className={styles.error}>{txError}</p> : null}
        <Button
          type="submit"
          fullwidth
          loading={step !== 'form'}
          disabled={!address || wrongChain || shortUsdc || shortHype || incomplete}
        >
          {step === 'form' ? t('submit') : t(`step.${step}`)}
        </Button>
        {!address ? (
          <p className={styles.note}>{t('connectFirst')}</p>
        ) : wrongChain ? (
          <p className={styles.note}>{t('wrongNetwork', { network: chain.name })}</p>
        ) : missing.length > 0 ? (
          <p className={styles.note}>{t('needs', { list: missing.join(', ') })}</p>
        ) : incomplete ? (
          <p className={styles.note}>{t('needsFix')}</p>
        ) : null}
      </div>
    </aside>
  );
};

export default SubmitPanel;
