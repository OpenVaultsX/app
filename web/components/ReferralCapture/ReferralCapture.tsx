'use client';

import React from 'react';

import { useReferralCapture } from './useReferralCapture';

/** Keeps the referral code of the link a visitor arrived with (`?ref=CODE`), the first one only; renders nothing. */
const ReferralCapture: React.FC = () => {
  useReferralCapture();
  return null;
};

export default ReferralCapture;
