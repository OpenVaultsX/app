'use client';

import React, { useEffect, useMemo, useState } from 'react';
import clsx from 'clsx';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useTranslations } from 'next-intl';

import { useHyperEvmBalances } from '@/lib/hooks/useHyperEvmBalances';
import { useStoredReferralCode } from '@/lib/hooks/useReferralCode';
import { useCodeOwner } from '@/lib/hooks/useReferrals';
import { useMarkets } from '@/lib/hooks/useMarkets';
import { createVaultSchema, TradingMode, type CreateVaultFormValues } from '@/lib/types/vault';
import Button from '@/ui/Button/Button';
import Input from '@/ui/Input/Input';

import ReferralCodeField from '@/components/Referrals/ReferralCodeField';

import CreatePreview from './CreatePreview';
import ExposureField from './ExposureField';
import FeeBlock from './FeeBlock';
import MarketsBlock from './MarketsBlock';
import ModeChoice from './ModeChoice';
import RuleRows from './RuleRows';
import SeedBlock from './SeedBlock';
import SubmitPanel from './SubmitPanel';
import { DEFAULTS, type PctKey } from './formMath';
import { useCreateVault } from './useCreateVault';
import { useFactoryReads } from './useFactoryReads';
import styles from './CreateVaultForm.module.scss';

const STEPS = ['basics', 'mode', 'rules', 'terms', 'seed'] as const;
type StepKey = (typeof STEPS)[number];
/** The fields each step owns: Continue is offered once they are valid. */
const FIELDS: Record<StepKey, (keyof CreateVaultFormValues)[]> = {
  basics: ['name', 'symbol'],
  mode: ['mode'],
  rules: ['markets', 'maxExposureX', 'priceBandPct', 'maxOrderNotionalPct', 'maxDrawdownPct', 'initialAgent'],
  terms: [
    'performanceFeePct',
    'lockupHours',
    'entryFeePct',
    'closeFeePct',
    'closeSlippagePct',
    'minLeaderSharePct',
    'liquidityBufferPct',
  ],
  seed: ['seedUsdc', 'referralCode'],
};
const STRICT_RULES: readonly PctKey[] = ['priceBandPct', 'maxOrderNotionalPct', 'maxDrawdownPct'];
const TERMS: readonly PctKey[] = [
  'lockupHours',
  'entryFeePct',
  'closeFeePct',
  'closeSlippagePct',
  'minLeaderSharePct',
  'liquidityBufferPct',
];

/**
 * Creating a vault in five steps (name, mode, rules, terms, seed) beside a live preview of the card and the terms
 * depositors will see. Every bound comes from the factory's limits or the contracts' constants; the create flow
 * itself (Terms, approval, createVault) is useCreateVault.
 */
const CreateVaultForm: React.FC = () => {
  const t = useTranslations('CreateVault');
  const balances = useHyperEvmBalances();
  const markets = useMarkets();
  const factoryReads = useFactoryReads();
  const { factory, limit, platformFloor } = factoryReads;
  const [editMarkets, setEditMarkets] = useState(false);
  const [step, setStep] = useState(0);

  const form = useForm<CreateVaultFormValues>({
    resolver: zodResolver(createVaultSchema),
    defaultValues: DEFAULTS,
    mode: 'onTouched',
  });
  const {
    register,
    handleSubmit,
    watch,
    setValue,
    trigger,
    getFieldState,
    formState: { errors },
  } = form;
  const {
    step: txStep,
    termsSigned,
    agentAddress,
    generateKey,
    onSubmit,
    txError,
  } = useCreateVault(setValue, factoryReads.creationFee, factoryReads.minCoreGas);

  // The referral code of the link the leader arrived with starts the field; they can edit or clear it.
  const [storedCode, setStoredCode] = useStoredReferralCode();
  useEffect(() => {
    if (storedCode && !getFieldState('referralCode').isDirty) setValue('referralCode', storedCode);
  }, [storedCode, getFieldState, setValue]);
  const referral = useCodeOwner(watch('referralCode'));

  // The leader's minimum share starts at what the platform requires (Platform settings); the leader may raise it.
  useEffect(() => {
    if (platformFloor !== null && !getFieldState('minLeaderSharePct').isDirty) {
      setValue('minLeaderSharePct', platformFloor);
    }
  }, [platformFloor, getFieldState, setValue]);

  const values = watch();
  const strict = values.mode === TradingMode.Strict;
  const marketLabel = useMemo(() => new Map((markets.data ?? []).map((m) => [m.asset, m.label])), [markets.data]);
  const shortLabel = (asset: number) => (marketLabel.get(asset) ?? `#${asset}`).replace(/-PERP$/, '');

  if (!factory) return <p className={styles.note}>{t('notDeployed')}</p>;

  const fieldError = (key: keyof CreateVaultFormValues) => (errors[key] ? t('invalid') : undefined);
  const key = STEPS[step];
  const next = async () => {
    if (await trigger(FIELDS[key])) setStep((s) => Math.min(STEPS.length - 1, s + 1));
  };

  let body: React.ReactNode = null;
  if (key === 'basics')
    body = (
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
        <p className={styles.hint}>{t('basicsHint')}</p>
      </div>
    );
  if (key === 'mode')
    body = (
      <ModeChoice
        mode={values.mode}
        onPick={(mode) => setValue('mode', mode, { shouldValidate: true })}
      />
    );
  if (key === 'rules')
    body = strict ? (
      <>
        <MarketsBlock
          markets={markets.data ?? []}
          allowedSpots={factoryReads.allowedSpots}
          allowedHip3={factoryReads.allowedHip3}
          selected={values.markets}
          onChange={(list) => setValue('markets', list, { shouldValidate: true })}
          editing={editMarkets}
          onEditing={setEditMarkets}
          invalid={Boolean(errors.markets)}
          shortLabel={shortLabel}
        />
        <p className={styles.hint}>{t('marketsNoCap', { count: values.markets.length })}</p>
        <ExposureField
          value={values.maxExposureX}
          onChange={(x) => setValue('maxExposureX', x, { shouldValidate: true })}
        />
        <RuleRows
          form={form}
          limit={limit}
          keys={STRICT_RULES}
          fieldError={fieldError}
        />
      </>
    ) : (
      <>
        <div className={styles.block}>
          <span className={styles.label}>{t('agentKey')}</span>
          <p className={styles.hint}>{t('agentKeyHint')}</p>
          <div className={styles.agentRow}>
            <Input
              id="initialAgent"
              aria-label={t('agentAddress')}
              placeholder={t('agentAddress')}
              error={fieldError('initialAgent')}
              {...register('initialAgent')}
            />
            <Button
              theme="secondary"
              onClick={generateKey}
            >
              {t('generateKey')}
            </Button>
          </div>
          {agentAddress ? <p className={styles.hint}>{t('keyStored')}</p> : null}
        </div>
        <RuleRows
          form={form}
          limit={limit}
          keys={['maxDrawdownPct']}
          fieldError={fieldError}
        />
      </>
    );
  if (key === 'terms')
    body = (
      <>
        <FeeBlock
          value={values.performanceFeePct}
          max={limit.performance}
          onChange={(value) => setValue('performanceFeePct', value, { shouldValidate: true })}
          error={fieldError('performanceFeePct')}
        />
        <RuleRows
          form={form}
          limit={limit}
          keys={TERMS}
          fieldError={fieldError}
        />
      </>
    );
  if (key === 'seed')
    body = (
      <>
        <SeedBlock
          value={values.seedUsdc}
          balance={balances.usdc}
          onChange={(value) => setValue('seedUsdc', value, { shouldValidate: true })}
          error={fieldError('seedUsdc')}
        />
        <div className={styles.block}>
          <ReferralCodeField
            id="referralCode"
            value={values.referralCode}
            onChange={(code) => {
              setValue('referralCode', code, { shouldValidate: true, shouldDirty: true });
              setStoredCode(code);
            }}
            emptyHint={t('referralHint')}
          />
        </div>
        <SubmitPanel
          form={form}
          strict={strict}
          creationFee={factoryReads.creationFee}
          minCoreGas={factoryReads.minCoreGas}
          balances={balances}
          step={txStep}
          termsSigned={termsSigned}
          txError={txError}
          referralUnknown={referral.unknown}
        />
      </>
    );

  return (
    <>
      <nav
        className={styles.stepper}
        aria-label={t('steps.label')}
      >
        {STEPS.map((s, i) => (
          <button
            key={s}
            type="button"
            className={clsx(i < step && styles.done, i === step && styles.on)}
            aria-current={i === step ? 'step' : undefined}
            disabled={i > step}
            onClick={() => setStep(i)}
          >
            <span>{i + 1}</span>
            {s === 'rules' && !strict ? t('steps.key') : t(`steps.${s}`)}
          </button>
        ))}
      </nav>
      <form
        className={styles.layout}
        onSubmit={handleSubmit(onSubmit)}
        noValidate
      >
        <div className={styles.form}>
          {body}
          <div className={styles.stepNav}>
            {step > 0 ? (
              <Button
                theme="secondary"
                onClick={() => setStep((s) => s - 1)}
              >
                {t('back')}
              </Button>
            ) : null}
            {step < STEPS.length - 1 ? <Button onClick={() => void next()}>{t('continue')}</Button> : null}
          </div>
        </div>
        <CreatePreview
          values={values}
          shortLabel={shortLabel}
          platformShare={factoryReads.platformShare !== undefined ? factoryReads.platformShare / 10_000 : null}
          referrer={referral.owner}
        />
      </form>
    </>
  );
};

export default CreateVaultForm;
