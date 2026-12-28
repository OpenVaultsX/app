'use client';

import { createStored } from '@/lib/hooks/useStored';

const isString = (value: unknown): value is string => typeof value === 'string';

/**
 * The referral code a visitor arrived with (`?ref=CODE` on any page), kept in this browser until a deposit or a
 * vault creation uses it. The first one seen stays unless the visitor edits it in the form.
 */
export const useStoredReferralCode = createStored<string>('openvaults:referral-code', '', isString);
