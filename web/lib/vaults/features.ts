/**
 * What a vault's implementation supports, read from the vault itself rather than from a list of addresses: the
 * referral platform's OpenVault (ReferralRouter codes on deposits, a leader referrer approved as a second builder, the
 * platform entry fee in millionths) shipped as one implementation, so one probe read (`platformEntryFeePpm`, which
 * earlier vaults do not have) tells whether the vault has all of them. Vaults created on an earlier factory answer
 * none; the pages hide their controls or say so instead of sending a transaction the vault would refuse.
 */
export type VaultFeatures = {
  /** Deposits take a referral code and the vault keeps a leader referrer (`deposit(assets, maxPrice, code)`). */
  referralCodes: boolean;
  /** The leader referrer is approved as a second builder next to the platform's (`referrerBuilder`). */
  referrerBuilder: boolean;
  /** The platform entry fee is kept in millionths (`platformEntryFeePpm`); earlier vaults keep basis points. */
  entryFeePpm: boolean;
  /** A public vault's market orders pay the platform's trading fee (`tunables().platformTradeFeeBps`). */
  tradeFee: boolean;
};

/** The features of a vault whose probe read succeeded (`referralPlatform`) or failed. */
export const vaultFeatures = (referralPlatform: boolean): VaultFeatures => ({
  referralCodes: referralPlatform,
  referrerBuilder: referralPlatform,
  entryFeePpm: referralPlatform,
  tradeFee: referralPlatform,
});
