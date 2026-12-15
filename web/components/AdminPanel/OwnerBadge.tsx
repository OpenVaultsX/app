'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { useAccount } from 'wagmi';

import Badge from '@/ui/Badge/Badge';

/** Card header badge: whether the connected wallet owns this contract, or a prompt to connect. */
const OwnerBadge: React.FC<{ isOwner: boolean }> = ({ isOwner }) => {
  const t = useTranslations('Admin');
  const { address: user } = useAccount();
  return user ? (
    <Badge tone={isOwner ? 'accent' : 'neutral'}>{isOwner ? t('youAreOwner') : t('readOnly')}</Badge>
  ) : (
    <Badge tone="neutral">{t('connectToEdit')}</Badge>
  );
};

export default OwnerBadge;
