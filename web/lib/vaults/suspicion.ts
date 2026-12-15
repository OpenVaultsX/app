import type { Address } from 'viem';

import type { OutsideItem } from './outside';

/**
 * Flags a vault whose API key used the account for more than trading, from its Hyperliquid ledger history and the
 * money outside the share price now. A hint on the page, not an on-chain fact (docs/knowledge A4–A9: what an API key
 * can sign). Movements the vault contract itself makes (recover, bridging, Circle's deposits) are not flagged.
 *
 * - `suspicious`: lending or borrowing in Earn, sub-accounts, creating a Hyperliquid vault, deploy auctions, or
 *   sending to another address: things a trading key has no reason to do with depositors' money.
 * - `unusual`: HYPE staking (cuts trading fees), a deposit into a Hyperliquid vault the vault does not track, money on
 *   an untracked HIP-3 dex, another account mode, untracked spot tokens, a liquidation.
 */
export type SuspicionLevel = 'none' | 'unusual' | 'suspicious';

export type SuspicionCode =
  | 'lending'
  | 'borrowing'
  | 'subAccount'
  | 'vaultCreate'
  | 'deployAuction'
  | 'sendOut'
  | 'staking'
  | 'untrackedVault'
  | 'untrackedDex'
  | 'accountMode'
  | 'untrackedToken'
  | 'liquidation';

const SUSPICIOUS = new Set<SuspicionCode>([
  'lending',
  'borrowing',
  'subAccount',
  'vaultCreate',
  'deployAuction',
  'sendOut',
]);

export type SuspicionReason = {
  code: SuspicionCode;
  level: Exclude<SuspicionLevel, 'none'>;
  /** Times seen in the history (0: seen only in the current balances). */
  count: number;
  /** Latest time in the history (ms), or null. */
  lastAt: number | null;
  /** USD involved, when the ledger or the balance gives it. */
  usd: number | null;
};

/** One Hyperliquid ledger entry, as the info API's userNonFundingLedgerUpdates returns its `delta`. */
export type LedgerEntry = {
  time: number;
  delta: { type: string } & Record<string, unknown>;
};

/** HyperCore system addresses: 0x20…<token index> per token, 0x2222… for HYPE. Transfers there bridge to HyperEVM. */
const isSystemAddress = (address: string) => {
  const a = address.toLowerCase();
  // First byte 0x20, then zeros up to the token index in the last bytes.
  return (
    a === '0x2222222222222222222222222222222222222222' || (a.startsWith('0x20') && a.slice(4, 24) === '0'.repeat(20))
  );
};

const num = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? Number(value) : NaN);

/** The ledger entry's reason, if it is one. */
function classify(
  entry: LedgerEntry,
  vault: string,
  tracked: Set<string>,
): { code: SuspicionCode; usd: number | null } | null {
  const d = entry.delta;
  const from = String(d.user ?? '').toLowerCase();
  const to = String(d.destination ?? '').toLowerCase();
  switch (d.type) {
    case 'borrowLend':
      if (d.operation === 'supply') return { code: 'lending', usd: d.token === 'USDC' ? num(d.amount) : null };
      if (d.operation === 'borrow') return { code: 'borrowing', usd: d.token === 'USDC' ? num(d.amount) : null };
      return null; // withdraw (what recover() does) and repay
    case 'subAccountTransfer':
      return { code: 'subAccount', usd: num(d.usdc) };
    case 'vaultCreate':
      return { code: 'vaultCreate', usd: num(d.usdc) };
    case 'deployGasAuction':
      return { code: 'deployAuction', usd: null };
    case 'vaultDeposit':
      return tracked.has(String(d.vault).toLowerCase()) ? null : { code: 'untrackedVault', usd: num(d.usdc) };
    case 'cStakingTransfer':
      return d.isDeposit ? { code: 'staking', usd: null } : null;
    case 'liquidation':
      return { code: 'liquidation', usd: num(d.accountValue) };
    case 'send':
    case 'spotTransfer':
    case 'internalTransfer':
      // Only money leaving the account for someone else; moves between its own balances, bridging to HyperEVM
      // (system addresses) and incoming transfers are the contract's own.
      if (from !== vault || to === vault || isSystemAddress(to)) return null;
      return { code: 'sendOut', usd: d.type === 'internalTransfer' ? num(d.usdc) : num(d.usdcValue) };
    default:
      return null;
  }
}

const OUTSIDE_CODE: Partial<Record<OutsideItem['kind'], SuspicionCode>> = {
  sub: 'subAccount',
  lend: 'lending',
  coreVault: 'untrackedVault',
  stake: 'staking',
  delegated: 'staking',
  dex: 'untrackedDex',
  mode: 'accountMode',
  token: 'untrackedToken',
};

export function vaultSuspicion(input: {
  vault: Address;
  trackedVaults: readonly Address[];
  ledger: readonly LedgerEntry[];
  outside: readonly OutsideItem[];
}): { level: SuspicionLevel; reasons: SuspicionReason[] } {
  const vault = input.vault.toLowerCase();
  const tracked = new Set(input.trackedVaults.map((a) => a.toLowerCase()));
  const byCode = new Map<SuspicionCode, SuspicionReason>();
  const add = (code: SuspicionCode, time: number | null, usd: number | null) => {
    const reason = byCode.get(code) ?? {
      code,
      level: SUSPICIOUS.has(code) ? ('suspicious' as const) : ('unusual' as const),
      count: 0,
      lastAt: null,
      usd: null,
    };
    if (time !== null) {
      reason.count += 1;
      reason.lastAt = Math.max(reason.lastAt ?? 0, time);
    }
    if (usd !== null && Number.isFinite(usd)) reason.usd = (reason.usd ?? 0) + usd;
    byCode.set(code, reason);
  };
  for (const entry of input.ledger) {
    const found = classify(entry, vault, tracked);
    if (found) add(found.code, entry.time, found.usd);
  }
  for (const item of input.outside) {
    const code = OUTSIDE_CODE[item.kind];
    if (code && !byCode.has(code)) add(code, null, item.usd);
  }
  const reasons = [...byCode.values()].sort(
    (a, b) => Number(b.level === 'suspicious') - Number(a.level === 'suspicious') || (b.lastAt ?? 0) - (a.lastAt ?? 0),
  );
  const level = reasons.some((r) => r.level === 'suspicious') ? 'suspicious' : reasons.length > 0 ? 'unusual' : 'none';
  return { level, reasons };
}
