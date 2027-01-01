'use client';

import React, { useEffect } from 'react';
import { useSearchParams } from 'next/navigation';

import { useStoredReferralCode } from '@/lib/hooks/useReferralCode';
import { isReferralCode, normalizeReferralCode, REFERRAL_PARAM } from '@/lib/referrals/code';

/** Keeps the referral code of the link a visitor arrived with (`?ref=CODE`), the first one only; renders nothing. */
const ReferralCapture: React.FC = () => {
  const params = useSearchParams();
  const [stored, setStored] = useStoredReferralCode();
  const code = normalizeReferralCode(params.get(REFERRAL_PARAM) ?? '');
  useEffect(() => {
    if (code && isReferralCode(code) && !stored) setStored(code);
  }, [code, stored, setStored]);
  return null;
};

export default ReferralCapture;
