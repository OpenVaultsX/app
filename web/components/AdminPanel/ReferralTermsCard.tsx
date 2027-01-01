'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import type { Abi } from 'viem';
import { useAccount, useReadContract } from 'wagmi';

import { referralRouterAbi, ReferralRouter } from '@/lib/contracts';
import { referralConstants as R } from '@/lib/contracts/generated/constants';
import { referralRouter, useReferralTerms } from '@/lib/hooks/useReferrals';
import { DAY } from '@/lib/math/thresholds';
import { sameAddress } from '@/lib/utils/address';
import { formatDuration } from '@/lib/utils/format';
import Card from '@/ui/Card/Card';

import AdminRow from './AdminRow';
import OwnerBadge from './OwnerBadge';
import { inRange, toWhole, type Send } from './admin';
import styles from './AdminPanel.module.scss';

/**
 * ReferralRouter.setReferralTerms: how long a referral binding lasts and how long a referred depositor pays no
 * platform entry fee, both read live by every vault. The router's owner changes each within the bounds written in the
 * router; the days typed here are sent as seconds.
 */
const ReferralTermsCard: React.FC<{ send: Send; pending: boolean }> = ({ send, pending }) => {
  const t = useTranslations('Admin');
  const { address: user } = useAccount();
  const owner = useReadContract({
    address: referralRouter,
    abi: ReferralRouter.owner,
    functionName: 'owner',
    query: { enabled: Boolean(referralRouter) },
  });
  const isOwner = sameAddress(user, owner.data);
  const terms = useReferralTerms();
  if (!referralRouter) return null;

  // setReferralTerms takes both values: the current ones with one replaced.
  const set = (key: 'duration' | 'discount', days: number | null) => {
    if (days === null || !terms) return null;
    const next = { ...terms, [key]: days * DAY };
    return send(referralRouter, referralRouterAbi as Abi, 'setReferralTerms', [next.duration, next.discount]);
  };
  const row = (key: 'duration' | 'discount', min: number, max: number, placeholder: string) => (
    <AdminRow
      key={key}
      label={t(`referralTerms.${key}`)}
      hint={t('tunables.range', { min: formatDuration(min), max: formatDuration(max) })}
      current={terms ? (terms[key] ? formatDuration(terms[key]) : t('tunables.off')) : '—'}
      canEdit={isOwner && Boolean(terms)}
      pending={pending}
      edit={{ placeholder, save: (input) => set(key, inRange(toWhole(input), min / DAY, max / DAY)) }}
    />
  );

  return (
    <Card
      title={t('referralTerms.title')}
      actions={<OwnerBadge isOwner={isOwner} />}
    >
      <p className={styles.note}>{t('referralTerms.note')}</p>
      {row('duration', Number(R.MIN_REFERRAL_DURATION), Number(R.MAX_REFERRAL_DURATION), '365')}
      {row('discount', 0, Number(R.MAX_REFEREE_DISCOUNT), '30')}
    </Card>
  );
};

export default ReferralTermsCard;
