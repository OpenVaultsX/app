import { factoryConstants, vaultConstants } from '@/lib/contracts/generated/constants';
import { DAY } from '@/lib/vaults/stats';

/** Contract limits the landing page states, from the generated contract constants. */

/** Most markets and tokens a public vault may hold at once. */
export const MAX_OPEN = Number(vaultConstants.MAX_ACTIVE);
/** Widest order price band around the oracle, in percent. */
export const MAX_PRICE_BAND_PCT = Number(factoryConstants.MAX_PRICE_BAND_BPS) / 100;
/** How long a drop past the drawdown limit must be seen before anyone can stop the vault, in minutes. */
export const CONFIRM_MINUTES = Number(vaultConstants.PRICE_CONFIRM_DELAY) / 60;
/** How often the drawdown checkpoint rolls forward, in hours. */
export const CHECKPOINT_HOURS = Number(vaultConstants.DRAWDOWN_WINDOW) / 3600;
/** An unpaid withdrawal lets anyone stop the vault after this many hours. */
export const GRACE_HOURS = Number(vaultConstants.WITHDRAWAL_GRACE) / 3600;
/** The leader's settings at creation, as the create form bounds them (lib/types/vault.ts mirrors VaultFactory). */
export const LIMITS = {
  performancePct: Number(factoryConstants.MAX_PERFORMANCE_FEE_BPS) / 100,
  entryPct: Number(factoryConstants.MAX_ENTRY_FEE_BPS) / 100,
  closePct: Number(factoryConstants.MAX_CLOSE_FEE_BPS) / 100,
  leaderSharePct: Number(factoryConstants.MAX_MIN_LEADER_SHARE_BPS) / 100,
  lockupDays: Number(factoryConstants.MAX_LOCKUP) / DAY,
};
