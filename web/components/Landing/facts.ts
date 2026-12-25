import { factoryConstants, vaultConstants } from '@/lib/contracts/generated/constants';

/**
 * Contract limits the landing page states. They come from the generated contract constants; the three that the
 * contracts gained with the no-market-caps change (OpenVaultBase.MAX_ACTIVE, VaultFactory.MIN_EXPOSURE_BPS and
 * NO_EXPOSURE_CAP_BPS) fall back to their values in contracts/src until `npm run contracts:sync` brings them in.
 */
const vault: Record<string, bigint> = vaultConstants;
const factory: Record<string, bigint> = factoryConstants;
const BPS = 10_000;

/** Most markets and tokens a public vault may hold at once. */
export const MAX_OPEN = Number(vault.MAX_ACTIVE ?? 30n);
/** The exposure cap a leader may pick, as multiples of the vault's value; the top value means no cap. */
export const MIN_EXPOSURE_X = Number(factory.MIN_EXPOSURE_BPS ?? 10_000n) / BPS;
export const NO_CAP_EXPOSURE_X = Number(factory.NO_EXPOSURE_CAP_BPS ?? 500_000n) / BPS;
/** Widest order price band around the oracle, in percent. */
export const MAX_PRICE_BAND_PCT = Number(factoryConstants.MAX_PRICE_BAND_BPS) / 100;
/** How long a drop past the drawdown limit must be seen before anyone can stop the vault, in minutes. */
export const CONFIRM_MINUTES = Number(vaultConstants.PRICE_CONFIRM_DELAY) / 60;
/** How often the drawdown checkpoint rolls forward, in hours. */
export const CHECKPOINT_HOURS = Number(vaultConstants.DRAWDOWN_WINDOW) / 3600;
/** An unpaid withdrawal lets anyone stop the vault after this many hours. */
export const GRACE_HOURS = Number(vaultConstants.WITHDRAWAL_GRACE) / 3600;
/** Smallest seed, in USDC. */
export const MIN_SEED_USDC = Number(factoryConstants.MIN_SEED) / 1e6;
/** The leader's settings at creation, as the create form bounds them (lib/types/vault.ts mirrors VaultFactory). */
export const LIMITS = {
  performancePct: Number(factoryConstants.MAX_PERFORMANCE_FEE_BPS) / 100,
  entryPct: Number(factoryConstants.MAX_ENTRY_FEE_BPS) / 100,
  closePct: Number(factoryConstants.MAX_CLOSE_FEE_BPS) / 100,
  leaderSharePct: Number(factoryConstants.MAX_MIN_LEADER_SHARE_BPS) / 100,
  lockupDays: Number(factoryConstants.MAX_LOCKUP) / 86_400,
};
