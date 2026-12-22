'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useTranslations } from 'next-intl';

import { useHyperEvmBalances } from '@/lib/hooks/useHyperEvmBalances';
import { useMarkets } from '@/lib/hooks/useMarkets';
import { createVaultSchema, TradingMode, type CreateVaultFormValues } from '@/lib/types/vault';
import Input from '@/ui/Input/Input';

import AdvancedSettings from './AdvancedSettings';
import FeeBlock from './FeeBlock';
import MarketsBlock from './MarketsBlock';
import ModeChoice from './ModeChoice';
import SeedBlock from './SeedBlock';
import SubmitPanel from './SubmitPanel';
import { ADVANCED, DEFAULTS, STRICT } from './formMath';
import { useCreateVault } from './useCreateVault';
import { useFactoryReads } from './useFactoryReads';
import styles from './CreateVaultForm.module.scss';

const CreateVaultForm: React.FC = () => {
  const t = useTranslations('CreateVault');
  const balances = useHyperEvmBalances();
  const markets = useMarkets();
  const factoryReads = useFactoryReads();
  const { factory, limit, platformFloor } = factoryReads;
  const [editMarkets, setEditMarkets] = useState(false);

  const form = useForm<CreateVaultFormValues>({
    resolver: zodResolver(createVaultSchema),
    defaultValues: DEFAULTS,
    // The button stays off until the form is valid, so a field shows its error once left, not on submit.
    mode: 'onTouched',
  });
  const {
    register,
    handleSubmit,
    watch,
    setValue,
    getFieldState,
    formState: { errors },
  } = form;
  const { step, agentKey, generateKey, onSubmit, txError } = useCreateVault(
    setValue,
    factoryReads.creationFee,
    factoryReads.minCoreGas,
  );

  // The leader's minimum share starts at what the platform requires (Platform settings); the leader may raise it.
  useEffect(() => {
    if (platformFloor !== null && !getFieldState('minLeaderSharePct').isDirty) {
      setValue('minLeaderSharePct', platformFloor);
    }
  }, [platformFloor, getFieldState, setValue]);

  const mode = watch('mode');
  const strict = mode === TradingMode.Strict;
  const marketLabel = useMemo(() => new Map((markets.data ?? []).map((m) => [m.asset, m.label])), [markets.data]);
  const shortLabel = (asset: number) => (marketLabel.get(asset) ?? `#${asset}`).replace(/-PERP$/, '');

  if (!factory) return <p className={styles.note}>{t('notDeployed')}</p>;

  const fieldError = (key: keyof CreateVaultFormValues) => (errors[key] ? t('invalid') : undefined);
  const advancedOpen =
    [...ADVANCED, ...(strict ? STRICT : []), 'initialAgent' as const].some((field) => fieldError(field)) || undefined;

  return (
    <form
      className={styles.layout}
      onSubmit={handleSubmit(onSubmit)}
      noValidate
    >
      <div className={styles.form}>
        <ModeChoice
          mode={mode}
          onPick={(next) => setValue('mode', next)}
        />

        <div className={styles.nameRow}>
          <Input
            id="name"
            label={t('name')}
            placeholder="Alpha Basis"
            error={fieldError('name')}
            {...register('name')}
          />
          <Input
            id="symbol"
            label={t('symbol')}
            placeholder="ovALPHA"
            error={fieldError('symbol')}
            {...register('symbol')}
          />
        </div>

        {strict ? (
          <MarketsBlock
            markets={markets.data ?? []}
            allowedSpots={factoryReads.allowedSpots}
            allowedHip3={factoryReads.allowedHip3}
            selected={watch('markets')}
            onChange={(next) => setValue('markets', next, { shouldValidate: true })}
            editing={editMarkets}
            onEditing={setEditMarkets}
            invalid={Boolean(errors.markets)}
            shortLabel={shortLabel}
          />
        ) : null}

        <FeeBlock
          value={watch('performanceFeePct')}
          max={limit.performance}
          onChange={(value) => setValue('performanceFeePct', value, { shouldValidate: true })}
          error={fieldError('performanceFeePct')}
        />

        <SeedBlock
          value={watch('seedUsdc')}
          balance={balances.usdc}
          onChange={(value) => setValue('seedUsdc', value, { shouldValidate: true })}
          error={fieldError('seedUsdc')}
        />

        <AdvancedSettings
          form={form}
          strict={strict}
          limit={limit}
          fieldError={fieldError}
          agentKey={agentKey}
          onGenerateKey={generateKey}
          open={advancedOpen}
        />
      </div>

      <SubmitPanel
        form={form}
        strict={strict}
        creationFee={factoryReads.creationFee}
        minCoreGas={factoryReads.minCoreGas}
        platformShare={factoryReads.platformShare}
        balances={balances}
        step={step}
        txError={txError}
        shortLabel={shortLabel}
      />
    </form>
  );
};

export default CreateVaultForm;
