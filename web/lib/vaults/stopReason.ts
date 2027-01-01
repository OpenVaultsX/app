/**
 * Why a vault stopped: the `reason` of its `EmergencyTriggered` event (OpenVaultBase's EMERGENCY_* constants). The
 * leader's own stop is shown as retiring the vault.
 */
export type StopReason = 'leader' | 'drawdown' | 'overdue' | 'keyMisuse';

const REASONS: Record<number, StopReason> = { 1: 'leader', 2: 'drawdown', 3: 'overdue', 4: 'keyMisuse' };

/**
 * The event's reason code from whatever carried it (a decoded event's number, an indexer row's number or string), or
 * null when it is missing or not one the contracts emit.
 */
export function stopReasonCode(raw: unknown): number | null {
  const code =
    typeof raw === 'number' || typeof raw === 'bigint' ? Number(raw) : typeof raw === 'string' ? Number(raw) : NaN;
  return Number.isInteger(code) && REASONS[code] ? code : null;
}

/** The `StopReason` message key for a reason code; null for an unknown one (the page then says only "Stopped"). */
export function stopReasonKey(code: number | null | undefined): StopReason | null {
  return code == null ? null : (REASONS[code] ?? null);
}
