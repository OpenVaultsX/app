/**
 * The landing page's worked example: what a deposit pays out under a vault's terms, in the order the contract charges
 * (OpenVaultQueue._deposit and withdraw). Illustrative: it assumes the vault holds positions worth 1x its value, so a
 * withdrawal closes positions worth what it takes, and leaves out the taker fee and slippage of those closes.
 */
export type ExampleTerms = {
  /** USD deposited. */
  deposit: number;
  /** Platform fee on deposits and the leader's entry fee, in percent. */
  platformEntryPct: number;
  entryPct: number;
  /** Leader's performance fee and the platform's part of it, in percent. */
  performancePct: number;
  platformSharePct: number;
  /** Close fee on the notional closed for the leaver, in percent. */
  closePct: number;
  /** The vault's return while the deposit is in, in percent. */
  returnPct: number;
};

export type ExampleResult = {
  platformFee: number;
  entryFee: number;
  /** What the shares are worth right after the deposit. */
  atEntry: number;
  /** What they are worth after the return. */
  grown: number;
  performanceFee: number;
  toLeader: number;
  toPlatform: number;
  closeFee: number;
  received: number;
};

export function depositExample(terms: ExampleTerms): ExampleResult {
  const platformFee = (terms.deposit * terms.platformEntryPct) / 100;
  const net = terms.deposit - platformFee;
  // The entry fee is taken from what is left and stays in the vault.
  const entryFee = (net * terms.entryPct) / 100;
  const atEntry = net - entryFee;
  const grown = atEntry * (1 + terms.returnPct / 100);
  // The entry price counts the fees paid, so the performance fee is due only above the whole deposit.
  const gain = Math.max(0, grown - terms.deposit);
  const performanceFee = (gain * terms.performancePct) / 100;
  const toPlatform = (performanceFee * terms.platformSharePct) / 100;
  const afterFee = grown - performanceFee;
  const closeFee = (afterFee * terms.closePct) / 100;
  return {
    platformFee,
    entryFee,
    atEntry,
    grown,
    performanceFee,
    toLeader: performanceFee - toPlatform,
    toPlatform,
    closeFee,
    received: afterFee - closeFee,
  };
}
