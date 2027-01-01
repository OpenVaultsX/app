'use client';

import type { Address, Hex } from 'viem';

import { useVault, type VaultAction } from '@/lib/data';
import { useCloseList } from '@/lib/hooks/useCloseList';
import { useVaultActions } from '@/lib/hooks/useVaultActions';

/** HYPE sent by `fundCoreGas` from the panel: about 250 transfers from HyperCore to HyperEVM at 200k gas and 0.1 gwei (W10). */
const GAS_TOPUP_WEI = 5_000_000_000_000_000n;

/** The calls the panel sends itself; the rest (a stop) is stated, not offered. */
const OFFERED: ReadonlySet<VaultAction['kind']> = new Set([
  'processWithdrawal',
  'recover',
  'reactivate',
  'fundCoreGas',
  'emergencyClose',
  'distribute',
]);

/** The vault's money map from its record, split into the calls offered, the ones only stated, and the alerts shown. */
export function useMoneyPanel({
  vault,
  kind,
  isLeader,
}: {
  vault: Address;
  kind: 'public' | 'api';
  isLeader: boolean;
}) {
  const { record } = useVault({ address: vault, kind });
  const actions = useVaultActions(vault);
  const closeList = useCloseList(vault);
  const money = record?.money?.rows.length ? record.money : null;

  const send = (a: VaultAction) => {
    const p = a.params;
    switch (a.kind) {
      case 'processWithdrawal':
        return actions.processWithdrawal(BigInt(p.id ?? '0'), closeList);
      case 'recover':
        return actions.recover(p.kind ?? 0, (p.args ?? '0x') as Hex);
      case 'reactivate':
        return actions.reactivate(p.asset ?? 0);
      case 'fundCoreGas':
        return actions.fundCoreGas(GAS_TOPUP_WEI);
      case 'emergencyClose':
        return actions.emergencyClose(p.markets ?? []);
      case 'distribute':
        return actions.distribute(BigInt(p.maxHolders ?? '50'));
      default:
        return undefined;
    }
  };

  return {
    money,
    offered: money?.actions.filter((a) => !a.stops && OFFERED.has(a.kind)) ?? [],
    stated: money?.actions.filter((a) => a.stops || !OFFERED.has(a.kind)) ?? [],
    alerts: money?.alerts.filter((a) => isLeader || !a.leaderOnly) ?? [],
    pending: actions.pending,
    send: (a: VaultAction) => void send(a),
  };
}
