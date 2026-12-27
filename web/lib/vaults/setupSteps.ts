/**
 * Setting up a vault takes several wallet confirmations and two waits for Hyperliquid. This lists them in order and
 * says which are done, from facts the page reads on chain (or from Hyperliquid), so a reload shows the same list:
 *
 *   terms     one signed message (no fee), skipped when the wallet signed the current Terms before
 *   approve   USDC approval of the seed for the factory, skipped when the allowance already covers it
 *   create    VaultFactory.createVault
 *   funded    no signature: HyperEVM hands the seed to the vault's Hyperliquid account
 *   activate  API-key mode only: OpenVault.activate opens the account for trading and registers the API key (the
 *             first deposit, order or withdrawal does it too). A public vault activates on the leader's first order.
 *   key       API-key mode only: the key shows on Hyperliquid. No signature, unless the vault has no key at all, when
 *             the leader sets one (setAgent).
 *   referral  API-key mode only, when the site has a referral code: the code is set on the vault's Hyperliquid account
 *             (signed by the API key in this browser, no wallet fee). Optional: trading does not wait for it.
 */
export type SetupKey = 'terms' | 'approve' | 'create' | 'funded' | 'activate' | 'key' | 'referral';

export type SetupStep = {
  key: SetupKey;
  done: boolean;
  /** The step asks the wallet for a signature (otherwise it is a wait). */
  wallet: boolean;
  /** Trading does not wait for it (the terminal opens once every other step is done). */
  optional?: boolean;
};

export type SetupFacts = {
  /** Public vault (TradingMode.Strict): no activation or API-key steps. */
  strict: boolean;
  /** Only before the vault exists: the create flow got past the Terms. */
  termsSigned?: boolean;
  /** Only before the vault exists: the USDC allowance covers the seed (or the approval went through). */
  approved?: boolean;
  /** The vault exists on chain. Everything before it is then done. */
  created: boolean;
  /** The vault's Hyperliquid account holds money. */
  funded?: boolean;
  /** `state.activated` on the vault. */
  activated?: boolean;
  /** `state.agent` is set (not the zero address). */
  hasAgent?: boolean;
  /** Hyperliquid lists `state.agent` among the vault's API keys. */
  keyLive?: boolean;
  /** The platform referral code on the vault's account: true set, false not set, undefined not read or not used. */
  referral?: boolean;
};

export function setupSteps(facts: SetupFacts): SetupStep[] {
  const { strict, created } = facts;
  const activated = created && Boolean(facts.activated);
  const steps: SetupStep[] = [
    { key: 'terms', done: created || Boolean(facts.termsSigned), wallet: true },
    { key: 'approve', done: created || Boolean(facts.approved), wallet: true },
    { key: 'create', done: created, wallet: true },
    // Activation needs the seed on Hyperliquid, so an activated vault was funded even if its account is empty now.
    { key: 'funded', done: activated || (created && Boolean(facts.funded)), wallet: false },
  ];
  if (strict) return steps;
  const keyLive = activated && Boolean(facts.keyLive);
  return [
    ...steps,
    { key: 'activate', done: activated, wallet: true },
    { key: 'key', done: keyLive, wallet: created && !facts.hasAgent },
    ...(facts.referral === undefined
      ? []
      : [{ key: 'referral' as const, done: keyLive && facts.referral, wallet: false, optional: true }]),
  ];
}

/** Every step trading needs is done (optional ones, like the referral code, may still be open). */
export const tradeReady = (steps: readonly SetupStep[]): boolean => steps.every((s) => s.done || s.optional);

/** The first step not done yet, or null when setup is complete. */
export const nextSetupStep = (steps: readonly SetupStep[]): SetupStep | null => steps.find((s) => !s.done) ?? null;

/** How many of the steps that are left will ask the wallet for a signature. */
export const signaturesLeft = (steps: readonly SetupStep[]): number => steps.filter((s) => !s.done && s.wallet).length;
