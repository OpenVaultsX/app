import { hexToString, stringToHex, type Hex } from 'viem';

import { TERMS_SITE } from '@/lib/config/terms';
import { referralConstants as R } from '@/lib/contracts/generated/constants';

/** What ReferralRouter.register accepts: MIN_CODE_LENGTH to MAX_CODE_LENGTH characters of a-z, 0-9 and "-" (upper
 *  case is folded). */
export const REFERRAL_CODE_RE = new RegExp(`^[a-z0-9-]{${R.MIN_CODE_LENGTH},${R.MAX_CODE_LENGTH}}$`);
/** The query parameter a referral link carries: /app?ref=CODE. */
export const REFERRAL_PARAM = 'ref';
export const ZERO_KEY: Hex = `0x${'0'.repeat(64)}`;

/** The code as the router stores it: trimmed, lower case. */
export const normalizeReferralCode = (input: string) => input.trim().toLowerCase();
export const isReferralCode = (code: string) => REFERRAL_CODE_RE.test(code);

/** The bytes32 key vaults and the factory take (ReferralRouter.key): the ASCII bytes, left-aligned, zero-padded.
 *  The zero key for an empty or invalid code (no referral). */
export const referralKey = (code: string): Hex => (isReferralCode(code) ? stringToHex(code, { size: 32 }) : ZERO_KEY);

/** The code behind a key, as `CodeRegistered` and `ReferrerSet` carry it. */
export const codeFromKey = (key: Hex) => hexToString(key, { size: 32 });

/** The link a code's owner shares: the app with the code in the query. */
export const referralLink = (code: string) => `${TERMS_SITE}/app?${REFERRAL_PARAM}=${code}`;
