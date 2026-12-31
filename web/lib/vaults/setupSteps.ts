/**
 * Setting up a vault takes several wallet confirmations and two waits for Hyperliquid. This lists them in order and
 * says which are done, from facts the page reads on chain (or from Hyperliquid), so a reload shows the same list:
 *
 *   terms     one signed message (no fee), skipped when the wallet signed the current Terms before
 *   approve   USDC approval of the seed for the factory, skipped when the allowance already covers it
 *   bigBlocks only when the market list makes the creation too big for a normal HyperEVM block (3M gas): the wallet
 *             signs Hyperliquid's `evmUserModify {usingBigBlocks: true}` (one message, no fee), and the site waits
 *             until the RPC's eth_usingBigBlocks says true. Skipped when the wallet is already on big blocks.
 *   create    VaultFactory.createVault
 *   funded    no signature: HyperEVM hands the seed to the vault's Hyperliquid account
 *   markets   public vault, only before it exists and only for a list longer than the creation holds: the draft's
 *             `listMarkets` calls (lib/create/draftPlan), each sized to a small block
 *   start     public vault of a factory with drafts: OpenVault.start fixes the market list and activates the vault;
 *             until then it takes no deposit or order (NotStarted)
 *   activate  API-key mode only: OpenVault.activate opens the account for trading and registers the API key (the
 *             first deposit, order or withdrawal does it too). A public vault activates at its leader's start.
 *   key       API-key mode only: the key shows on Hyperliquid. No signature, unless the vault has no key at all, when
 *             the leader sets one (setAgent).
 *   referral  API-key mode only, when the site has a referral code: the code is set on the vault's Hyperliquid account
 *             (signed by the API key in this browser, no wallet fee). Optional: trading does not wait for it.
 *   bigBlocksOff  after creation, while the creator's wallet is still on big blocks: the same message with false
 *             puts it back on normal blocks. Optional: a wallet may stay on big blocks.
 */
export type SetupKey =
  | 'terms'
  | 'approve'
  | 'bigBlocks'
  | 'create'
  | 'markets'
  | 'funded'
  | 'start'
  | 'activate'
  | 'key'
  | 'referral'
  | 'bigBlocksOff';

export type SetupStep = {
  key: SetupKey;
  done: boolean;
  /** The step asks the wallet for a signature (otherwise it is a wait). */
  wallet: boolean;
  /** Trading does not wait for it (the terminal opens once every other step is done). */
  optional?: boolean;
  /** The step is closed without its outcome: the referral code could not be applied to this vault (the list says so
   *  once; nothing nags). */
  closed?: 'notApplicable';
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
  /** The platform referral on the vault's account (sources/account `ReferralStatus`); undefined: not read or not
   *  used. `notApplicable` closes the step without its outcome. */
  referral?: 'set' | 'notSet' | 'notApplicable';
  /** Only before the vault exists: the market list makes the creation too big for a normal block (formMath
   *  creationGas). */
  bigBlock?: boolean;
  /** The creator's wallet is set to big blocks on HyperEVM (eth_usingBigBlocks); undefined when not read (another
   *  wallet's vault, the devnet). */
  bigBlocksOn?: boolean;
  /** Only before the vault exists: the draft's `listMarkets` calls after the creation (lib/create/draftPlan). */
  batches?: number;
  /** Public vault: `draft()` reads false, the leader has started it. Undefined: a vault of a factory without drafts
   *  (activated by its first order), or not read; no start step then. */
  started?: boolean;
};

export function setupSteps(facts: SetupFacts): SetupStep[] {
  const { strict, created } = facts;
  const activated = created && Boolean(facts.activated);
  const before: SetupStep[] = [
    { key: 'terms', done: created || Boolean(facts.termsSigned), wallet: true },
    { key: 'approve', done: created || Boolean(facts.approved), wallet: true },
    ...(!created && facts.bigBlock
      ? [{ key: 'bigBlocks' as const, done: Boolean(facts.bigBlocksOn), wallet: true }]
      : []),
    { key: 'create', done: created, wallet: true },
    // Activation needs the seed on Hyperliquid, so an activated vault was funded even if its account is empty now.
    { key: 'funded', done: activated || (created && Boolean(facts.funded)), wallet: false },
  ];
  // Offered once the vault exists, while the wallet is still on big blocks; a wallet switched back shows it done
  // only in a flow that needed the switch (a vault page cannot tell and simply drops it).
  const after: SetupStep[] =
    created && (facts.bigBlocksOn === true || (facts.bigBlock && facts.bigBlocksOn === false))
      ? [{ key: 'bigBlocksOff', done: facts.bigBlocksOn === false, wallet: true, optional: true }]
      : [];
  if (strict) {
    // A new public vault always has the start; one that exists has it when its factory has drafts.
    const start: SetupStep[] =
      !created || facts.started !== undefined
        ? [{ key: 'start', done: created && Boolean(facts.started), wallet: true }]
        : [];
    const markets: SetupStep[] = !created && facts.batches ? [{ key: 'markets', done: false, wallet: true }] : [];
    // The batches go right after the creation; the start waits for the seed on Hyperliquid (`funded`).
    return [...before.slice(0, -1), ...markets, ...before.slice(-1), ...start, ...after];
  }
  const keyLive = activated && Boolean(facts.keyLive);
  return [
    ...before,
    { key: 'activate', done: activated, wallet: true },
    { key: 'key', done: keyLive, wallet: created && !facts.hasAgent },
    ...(facts.referral === undefined
      ? []
      : [
          {
            key: 'referral' as const,
            done: keyLive && facts.referral !== 'notSet',
            wallet: false,
            optional: true,
            ...(keyLive && facts.referral === 'notApplicable' ? { closed: 'notApplicable' as const } : {}),
          },
        ]),
    ...after,
  ];
}

/**
 * Which facts the list depends on have answered (a query that succeeded or failed; a failed one leaves its step not
 * done). Until every fact a step needs has answered the list is not drawn at all: a list that grows a step when the
 * referral read lands, or flips "Setup not finished" on and off, is worse than a moment's wait.
 */
export type FactReads = {
  details: boolean;
  strict: boolean;
  activated: boolean;
  hasAgent: boolean;
  /** The devnet with its simulated HyperCore: the key is read from the LocalCore contract. */
  local: boolean;
  /** The site has a referral code to check. */
  referralOn: boolean;
  /** The connected wallet is the leader: its big-blocks setting is read. */
  leaderHere: boolean;
  settled: {
    account: boolean;
    localAgent: boolean;
    liveAgents: boolean;
    referral: boolean;
    bigBlocks: boolean;
    /** Public vault: `draft()` has answered (or failed: a factory without drafts). */
    draft?: boolean;
  };
};

export function readinessPending(facts: FactReads): boolean {
  if (!facts.details) return true;
  // The seed's arrival is read from the account, unless activation already proves it.
  if (!facts.activated && !facts.settled.account) return true;
  if (facts.strict && facts.settled.draft === false) return true;
  if (!facts.strict) {
    if (facts.hasAgent && !(facts.local ? facts.settled.localAgent : facts.settled.liveAgents)) return true;
    if (facts.referralOn && !facts.settled.referral) return true;
  }
  if (facts.leaderHere && !facts.settled.bigBlocks) return true;
  return false;
}

/** Every step trading needs is done (optional ones, like the referral code, may still be open). */
export const tradeReady = (steps: readonly SetupStep[]): boolean => steps.every((s) => s.done || s.optional);

/** The first step not done yet, or null when setup is complete. */
export const nextSetupStep = (steps: readonly SetupStep[]): SetupStep | null => steps.find((s) => !s.done) ?? null;

/** How many of the steps that are left will ask the wallet for a signature. */
export const signaturesLeft = (steps: readonly SetupStep[]): number => steps.filter((s) => !s.done && s.wallet).length;
