'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import Sparkline from '@/components/Sparkline/Sparkline';
import { Link } from '@/i18n/routing';
import { useVaultSuspicion } from '@/lib/hooks/useVaultSuspicion';
import type { ListedVault, VaultTag } from '@/lib/vaults/listing';
import { formatCompactUsd, formatFraction, formatPct, shortAddress } from '@/lib/utils/format';
import Badge from '@/ui/Badge/Badge';
import HyperliquidMark from '@/ui/HyperliquidMark/HyperliquidMark';

import styles from './VaultRow.module.scss';

const TAG_TONE: Record<VaultTag, 'neutral' | 'accent' | 'danger'> = {
  agent: 'neutral',
  strict: 'accent',
  protocol: 'accent',
  leader: 'neutral',
  stopped: 'danger',
};

/** "Suspicious" or "Unusual activity" when the vault's API key history says so (from its Hyperliquid ledger). */
const SuspicionBadge: React.FC<{ vault: Address }> = ({ vault }) => {
  const t = useTranslations('VaultList');
  const { level } = useVaultSuspicion(vault, { hasKey: true });
  if (level === 'none') return null;
  return <Badge tone={level === 'suspicious' ? 'danger' : 'neutral'}>{t(`suspicion.${level}`)}</Badge>;
};

/** One vault in the list: ours open their page here, Hyperliquid's open on app.hyperliquid.xyz. */
const VaultRow: React.FC<{ vault: ListedVault; now: number }> = ({ vault, now }) => {
  const t = useTranslations('VaultList');
  const tone = (value: number | null) => value !== null && (value >= 0 ? styles.up : styles.down);
  const ageDays = vault.createdAt === null ? null : Math.max(0, Math.floor((now - vault.createdAt) / 86_400));

  const cells = (
    <>
      <span className={styles.identity}>
        <span className={styles.name}>{vault.name}</span>
        <span className={styles.leader}>{t('by', { address: shortAddress(vault.leader) })}</span>
      </span>
      <span className={styles.mode}>
        {vault.source === 'hyperliquid' ? (
          <Badge tone="hyperliquid">
            <HyperliquidMark />
            {t('source.hyperliquid')}
          </Badge>
        ) : null}
        {vault.tags.map((tag) => (
          <Badge
            key={tag}
            tone={TAG_TONE[tag]}
          >
            {t(`tag.${tag}`)}
          </Badge>
        ))}
        {vault.source === 'openvaults' && vault.tags.includes('agent') ? (
          <SuspicionBadge vault={vault.address} />
        ) : null}
      </span>
      <span className={styles.cell}>
        <span className={styles.cellLabel}>{t('tvl')}</span>
        {formatCompactUsd(vault.tvl)}
      </span>
      <span className={clsx(styles.cell, tone(vault.month))}>
        <span className={styles.cellLabel}>{t('month')}</span>
        {vault.month === null ? '—' : formatPct(vault.month * 100)}
      </span>
      <span className={clsx(styles.cell, tone(vault.apr))}>
        <span className={styles.cellLabel}>{t('apr')}</span>
        {formatFraction(vault.apr)}
      </span>
      <span className={styles.cell}>
        <span className={styles.cellLabel}>{t('age')}</span>
        {ageDays === null ? '—' : t('ageValue', { days: ageDays })}
      </span>
      <span className={styles.spark}>
        <Sparkline values={vault.spark} />
      </span>
    </>
  );

  return (
    <Link
      href={vault.source === 'openvaults' ? `/vault/${vault.address}` : `/hyperliquid/${vault.address}`}
      className={styles.row}
    >
      {cells}
    </Link>
  );
};

export default React.memo(VaultRow);
