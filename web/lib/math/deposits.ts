/**
 * Whether a vault takes a deposit right now: the one rule the site, the indexer and the deposit hook apply before a
 * Deposit control is shown or a transaction is built. A deposit our wrapper sends into a vault that refuses it is
 * turned back by HyperCore and sits as free USDC in the user's wrapper account (knowledge V18), so a vault whose
 * state is not `open` gets no deposit control, and `unknown` (the flags not read yet) is never treated as open.
 *
 * Hyperliquid refuses a vault deposit when (V18, each with its source there):
 *  - the vault is closed (`isClosed`: everyone was paid out, VL);
 *  - the vault is an internal strategy of a parent (`relationship` 'child'): it takes money only from its parent;
 *  - the vault's leader is the protocol leader 0xcccc…cccc and the vault is not HLP itself: a deprecated protocol
 *    vault (the Liquidator, 2026-12-28) that app.hyperliquid.xyz labels "This vault does not accept deposits" while
 *    `vaultDetails` still says `allowDeposits: true`;
 *  - `allowDeposits` is false (the API's flag; the leader closed deposits).
 * Our own vaults map onto the same fields: `isClosed` = the emergency stop, `allowDeposits` = the contract takes a
 * deposit (activated, not stopped).
 */

export type DepositState = 'open' | 'closed' | 'refused' | 'unknown';

/** Why a vault is not open: `closed` the vault is closed, `child` an internal strategy, `protocolLeader` a protocol
 *  vault other than HLP, `depositsOff` the flag says no, `unread` the flags are not read yet. */
export type DepositReason = 'closed' | 'child' | 'protocolLeader' | 'depositsOff' | 'unread';

export type DepositVerdict = { state: DepositState; reason: DepositReason | null };

/** Hyperliquid's own leader address: HLP's and every protocol vault's (`vaultDetails.leader`, live 2026-12-28). */
export const PROTOCOL_LEADER = '0xcccccccccccccccccccccccccccccccccccccccc';
/** HLP (mainnet): the one protocol-led vault that takes deposits (`vaultDetails` live 2026-12-28, 4-day lock, V1). */
export const HLP_VAULT = '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303';

export type DepositFlags = {
  kind: 'hyperliquid' | 'public' | 'api';
  address: string;
  leader: string | null;
  /** Hyperliquid's `relationship.type`; null for ours. */
  relationship: string | null;
  /** Hyperliquid: `isClosed`; ours: the emergency stop. Null while not read. */
  isClosed: boolean | null;
  /** Hyperliquid: `allowDeposits`; ours: the contract takes deposits. Null while not read. */
  allowDeposits: boolean | null;
};

const same = (a: string | null, b: string) => a !== null && a.toLowerCase() === b;

export const isProtocolLeader = (leader: string | null): boolean => same(leader, PROTOCOL_LEADER);

/** A protocol-led native vault that is not HLP: deprecated, deposits refused whatever the flags say. */
export const isDeprecatedProtocolVault = (v: Pick<DepositFlags, 'kind' | 'address' | 'leader'>): boolean =>
  v.kind === 'hyperliquid' && isProtocolLeader(v.leader) && !same(v.address, HLP_VAULT);

export function depositState(v: DepositFlags): DepositVerdict {
  if (v.kind === 'hyperliquid' && v.relationship === 'child') return { state: 'refused', reason: 'child' };
  if (v.isClosed === true) return { state: 'closed', reason: 'closed' };
  if (isDeprecatedProtocolVault(v)) return { state: 'refused', reason: 'protocolLeader' };
  if (v.allowDeposits === false) return { state: 'refused', reason: 'depositsOff' };
  if (v.isClosed === null || v.allowDeposits === null) return { state: 'unknown', reason: 'unread' };
  return { state: 'open', reason: null };
}

/** A vault no deposit should be offered for: refused or closed (unknown is disabled, not refused). */
export const depositsRefused = (state: DepositState | null | undefined): boolean =>
  state === 'refused' || state === 'closed';
