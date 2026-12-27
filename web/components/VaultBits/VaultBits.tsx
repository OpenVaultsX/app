'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import InkDot from '@/components/VaultArt/InkDot';
import { useSavedVaults } from '@/lib/hooks/useStored';
import { formatFraction, shortAddress } from '@/lib/utils/format';
import { exposureCap, riskLevel, RISK_STEPS } from '@/lib/vaults/discover';
import { gapOf, leaderLabel, type GapField, type VaultStats } from '@/lib/vaults/stats';
import Button from '@/ui/Button/Button';
import DotBar from '@/ui/DotBar/DotBar';

import styles from './VaultBits.module.scss';

/** Why a figure shows "—": the adapter's reason as a sentence (for a `title` or a note), undefined when the figure is
 *  there or no reason is known. */
export function useGapHint() {
  const t = useTranslations('VaultBits');
  return (vault: Pick<VaultStats, 'gaps'> & Partial<VaultStats>, field: GapField): string | undefined => {
    const reason = gapOf(vault, field);
    return reason ? t(`gap.${reason}`) : undefined;
  };
}

/** The risk level as a badge with a four-step meter. Its tooltip gives the rule (the drawdown steps) and, for our
 *  vaults, what the contract does about exposure. `short`: "Very high" without "risk", where a column or the card
 *  already says it is the risk (and a narrow card needs the room). */
export const RiskBadge: React.FC<{ vault: VaultStats; short?: boolean }> = ({ vault, short }) => {
  const t = useTranslations('VaultBits');
  const hint = useGapHint();
  const level = riskLevel(vault);
  const label = t(`risk.level${level}`);
  const shown = short ? t(`risk.short${level}`) : label;
  const cap = exposureCap(vault);
  const why = [
    t('risk.rule', {
      dd:
        vault.maxDrawdown === null
          ? (hint(vault, 'maxDrawdown') ?? t('risk.noneYet'))
          : `−${formatFraction(vault.maxDrawdown)}`,
      low: RISK_STEPS[0] * 100,
      medium: RISK_STEPS[1] * 100,
      high: RISK_STEPS[2] * 100,
    }),
    cap === 'offchain'
      ? t('risk.capApi')
      : cap === 'none'
        ? t('risk.capNone')
        : typeof cap === 'number'
          ? t('risk.cap', { x: cap })
          : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <span
      className={clsx(styles.risk, styles[`r${level}`])}
      title={short ? `${label}. ${why}` : why}
    >
      <DotBar
        value={level}
        max={4}
        steps={4}
        rows={2}
        tone="current"
        label={t('risk.meter')}
        text={level ? t('risk.meterText', { label, level }) : t('risk.noRecord')}
      />
      {shown}
    </span>
  );
};

/** Public, API or Hyperliquid, as a small tag; API in the warning colour (the leader is trusted). */
export const ModeTag: React.FC<{ vault: Pick<VaultStats, 'mode'>; you?: boolean }> = ({ vault, you }) => {
  const t = useTranslations('VaultBits');
  if (you) return <span className={clsx(styles.tag, styles.you)}>{t('mode.yours')}</span>;
  return (
    <span
      className={clsx(styles.tag, vault.mode === 'api' && styles.api)}
      title={vault.mode === 'api' ? t('mode.apiHint') : undefined}
    >
      {t(`mode.${vault.mode}`)}
    </span>
  );
};

/** Save / Saved: the vault shows in the sidebar for watching. */
export const SaveButton: React.FC<{ vault: Pick<VaultStats, 'address'>; size?: 'small' | 'medium' }> = ({
  vault,
  size = 'small',
}) => {
  const t = useTranslations('VaultBits');
  const [saved, setSaved] = useSavedVaults();
  const key = vault.address.toLowerCase();
  const on = saved.includes(key);
  return (
    <Button
      theme="secondary"
      size={size}
      aria-pressed={on}
      onClick={(event) => {
        event.stopPropagation();
        setSaved(on ? saved.filter((a) => a !== key) : [...saved, key]);
      }}
    >
      {on ? t('saved') : t('save')}
    </Button>
  );
};

/** The leader's face: the avatar from their profile, else their ink (the same on every vault they lead). */
export const LeaderMark: React.FC<{ vault: Pick<VaultStats, 'leader' | 'profile'>; className?: string }> = ({
  vault,
  className,
}) =>
  vault.profile?.avatar ? (
    <img
      src={vault.profile.avatar}
      alt=""
      className={clsx(styles.avatar, className)}
      loading="lazy"
      referrerPolicy="no-referrer"
    />
  ) : (
    <InkDot
      seed={`leader:${vault.leader}`}
      monthReturn={0.06}
      className={className}
    />
  );

/** The leader's name from their profile, else the short address. */
export const leaderName = (vault: Pick<VaultStats, 'leader' | 'profile'>) => leaderLabel(vault, shortAddress);
