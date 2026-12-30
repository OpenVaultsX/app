'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import { useCodeOwner } from '@/lib/hooks/useReferrals';
import { normalizeReferralCode } from '@/lib/referrals/code';
import { shortAddress } from '@/lib/utils/format';
import Input from '@/ui/Input/Input';

type Props = {
  id: string;
  value: string;
  onChange: (code: string) => void;
  /** Shown under the field when the code is empty. */
  emptyHint?: string;
  compact?: boolean;
};

/**
 * A referral code as typed or brought by a link, checked against the ReferralRouter: the owner's address when it is
 * registered, a note when nobody owns it. Empty means no referral.
 */
const ReferralCodeField: React.FC<Props> = ({ id, value, onChange, emptyHint }) => {
  const t = useTranslations('Referrals');
  const { valid, owner, unknown, loading } = useCodeOwner(value);
  const status = !value
    ? emptyHint
    : !valid
      ? t('field.invalid')
      : loading
        ? t('field.checking')
        : owner
          ? t('field.owner', { owner: shortAddress(owner) })
          : unknown
            ? t('field.unknown')
            : undefined;
  return (
    <Input
      id={id}
      label={t('field.label')}
      placeholder={t('field.placeholder')}
      autoComplete="off"
      spellCheck={false}
      value={value}
      onChange={(event) => onChange(normalizeReferralCode(event.target.value))}
      error={value && (unknown || !valid) ? status : undefined}
      hint={value && (unknown || !valid) ? undefined : status}
    />
  );
};

export default ReferralCodeField;
