'use client';

import type { Address } from 'viem';

import type { VaultContract } from '@/lib/vaults/contract';
import { useNow } from '@/lib/hooks/useNow';
import { usePayState } from '@/lib/hooks/usePayState';
import { useCloseList } from '@/lib/hooks/useCloseList';
import { useStopArgs } from '@/lib/hooks/useStopArgs';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import { GAS_TOPUP_WEI } from '@/lib/hooks/useWithdrawFlow';
import { useWithdrawals, type WithdrawalRow } from '@/lib/hooks/useWithdrawals';
import { sameAddress } from '@/lib/utils/address';
import { WITHDRAWAL_GRACE_S } from '@/lib/vaults/math';
import { needThrough } from '@/lib/vaults/quotes';
import { addGasAndFinish, type PayState } from '@/lib/vaults/unpaid';

export type RowState = PayState | 'paid' | 'stopped' | null;

/**
 * The rows the panel lists, newest first: every unpaid withdrawal, then the wallet's own paid ones (its last five).
 * Each with its age, whether its grace is over, how many unpaid ones are ahead of it, and what its payment waits for;
 * payments go in request order, so only the oldest unpaid gets the gas finish.
 */
export function withdrawalRows({
  rows,
  user,
  now,
  stopped,
  stateOf,
}: {
  rows: WithdrawalRow[];
  user: Address | undefined;
  now: number;
  stopped: boolean;
  stateOf: (row: WithdrawalRow) => PayState | null;
}) {
  const unpaid = rows.filter((row) => !row.paid);
  const oldest = unpaid.at(-1);
  const mine = rows.filter((row) => sameAddress(row.owner, user)).slice(0, 5);
  const shown = [...unpaid, ...mine.filter((row) => row.paid)];
  return shown.map((row) => {
    const age = now - row.requestedAt;
    const state: RowState = row.paid ? 'paid' : stopped ? 'stopped' : stateOf(row);
    return {
      row,
      age,
      overdue: !row.paid && age >= WITHDRAWAL_GRACE_S,
      isMine: sameAddress(row.owner, user),
      ahead: rows.filter((r) => r.id < row.id && !r.paid).length,
      state,
      finish: state === 'gas' && row.id === oldest?.id,
    };
  });
}

/** The vault's recent withdrawals with what each payment waits for, and the calls that push them forward. */
export function useWithdrawalsPanel({
  vault,
  details,
  user,
}: {
  vault: Address;
  details: VaultContract;
  user?: Address;
}) {
  const actions = useVaultActions(vault);
  const stop = useStopArgs(vault);
  const closeList = useCloseList(vault);
  const now = useNow(10_000);
  const rows = useWithdrawals(vault, details.state.nextWithdrawalId);
  const unpaid = rows.filter((row) => !row.paid);
  const pay = usePayState(vault, unpaid.length > 0);
  const stopped = details.state.emergency;
  return {
    hasUnpaid: unpaid.length > 0,
    stopped,
    items: withdrawalRows({
      rows,
      user,
      now,
      stopped,
      stateOf: (row) => pay.stateOf(row, needThrough(rows, row.id, pay.pOut ?? 0n)),
    }),
    walletHype: pay.walletHype,
    pending: actions.pending,
    error: actions.error,
    finish: (id: bigint) => void addGasAndFinish(actions, { id, topUp: GAS_TOPUP_WEI, markets: closeList }),
    stop: (id: bigint) => actions.triggerEmergency(id, stop),
    process: (id: bigint) => actions.processWithdrawal(id, closeList),
  };
}
