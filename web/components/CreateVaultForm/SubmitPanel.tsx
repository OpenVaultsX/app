'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { formatEther, zeroAddress } from 'viem';
import { useAccount, useReadContract } from 'wagmi';
import type { UseFormReturn } from 'react-hook-form';

import FundWallet from '@/components/FundWallet/FundWallet';
import SetupSteps from '@/components/VaultReadiness/SetupSteps';
import { chain, deployment, isLocal, usdcAddress } from '@/lib/config/network';
import { erc20Abi } from '@/lib/contracts';
import { useBigBlocks } from '@/lib/hooks/useBigBlocks';
import { createVaultSchema, type CreateVaultFormValues } from '@/lib/types/vault';
import { formatUsd } from '@/lib/utils/format';
import { setupSteps, signaturesLeft, type SetupKey } from '@/lib/vaults/setupSteps';
import Button from '@/ui/Button/Button';

import { coreGasWei, creationGas, hypeAmount, parseUnitsSafe, type Step } from './formMath';
import styles from './CreateVaultForm.module.scss';

type Props = {
  form: UseFormReturn<CreateVaultFormValues>;
  strict: boolean;
  creationFee: bigint | undefined;
  minCoreGas: bigint | undefined;
  balances: { usdc?: bigint; hype?: bigint };
  step: Step;
  /** The create flow got past the Terms in this visit. */
  termsSigned: boolean;
  txError: string | null;
  /** The referral code typed is registered to nobody: the factory would refuse it. */
  referralUnknown?: boolean;
};

/** The setup step whose wallet prompt is open during each stage of the create flow. */
const SIGNING: Partial<Record<Step, SetupKey>> = {
  terms: 'terms',
  approving: 'approve',
  bigBlocks: 'bigBlocks',
  creating: 'create',
};

/** The side column: the depositor's preview, what creating costs now, and the submit button with what blocks it. */
const SubmitPanel: React.FC<Props> = ({
  form,
  strict,
  creationFee,
  minCoreGas,
  balances,
  step,
  termsSigned,
  txError,
  referralUnknown = false,
}) => {
  const t = useTranslations('CreateVault');
  const ts = useTranslations('Setup');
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
  const incomplete = missing.length > 0 || !createVaultSchema.safeParse(draft).success || referralUnknown;
  const shortUsdc = address !== undefined && balances.usdc !== undefined && seedValue > balances.usdc;
  const shortHype = address !== undefined && balances.hype !== undefined && hypeNeeded > balances.hype;
  // The approval step is skipped when the factory may already take the seed: read from the chain, so a reload after
  // an approval that went through (and a createVault that did not) starts at "Create the vault".
  const allowance = useReadContract({
    address: usdcAddress,
    abi: erc20Abi,
    functionName: 'allowance',
    args: [address ?? zeroAddress, deployment?.factory ?? zeroAddress],
    chainId: chain.id,
    query: { enabled: Boolean(address && deployment?.factory), refetchInterval: step === 'form' ? false : 4_000 },
  });
  const passed = (stage: Step) => {
    const order: Step[] = ['form', 'terms', 'approving', 'bigBlocks', 'creating', 'created'];
    return order.indexOf(step) > order.indexOf(stage);
  };
  // A long market list is created in a big block: the wallet's block type is read from the RPC (not on the devnet,
  // whose blocks hold everything) and polled while the flow waits for the switch to land.
  const bigBlock = strict && !isLocal && creationGas(draft.markets.length).bigBlock;
  const bigBlocks = useBigBlocks(bigBlock || step === 'created' ? address : undefined, step === 'bigBlocks');
  const steps = setupSteps({
    strict,
    created: step === 'created',
    termsSigned: termsSigned || passed('terms'),
    approved: passed('approving') || (seedValue > 0n && allowance.data !== undefined && allowance.data >= seedValue),
    bigBlock,
    bigBlocksOn: bigBlocks.data,
  });

  return (
    <div className={styles.block}>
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
        <div className={styles.setup}>
          <p className={styles.note}>{ts('intro', { count: signaturesLeft(steps) })}</p>
          <SetupSteps
            steps={steps}
            signing={SIGNING[step] ?? null}
          />
          <p className={styles.note}>{ts('afterCreate')}</p>
        </div>
        {!address ? (
          <p className={styles.note}>{t('connectFirst')}</p>
        ) : wrongChain ? (
          <p className={styles.note}>{t('wrongNetwork', { network: chain.name })}</p>
        ) : missing.length > 0 ? (
          <p className={styles.note}>{t('needs', { list: missing.join(', ') })}</p>
        ) : referralUnknown ? (
          <p className={styles.note}>{t('referralUnknown')}</p>
        ) : incomplete ? (
          <p className={styles.note}>{t('needsFix')}</p>
        ) : null}
      </div>
    </div>
  );
};

export default SubmitPanel;
