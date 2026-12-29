'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { parseEther, parseEventLogs, type Address, type TransactionReceipt } from 'viem';
import { useReadContract, useReadContracts } from 'wagmi';

import { openVaultAbi } from '@/lib/contracts';
import { vaultConstants } from '@/lib/contracts/generated/constants';
import { useNow } from '@/lib/hooks/useNow';
import { useOpenMarkets } from '@/lib/hooks/useOpenMarkets';
import { usePayState } from '@/lib/hooks/usePayState';
import { usePlatformTunables } from '@/lib/hooks/usePlatformTunables';
import { useWithdrawnVaults } from '@/lib/hooks/useStored';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import { useWithdrawals, type WithdrawalRow } from '@/lib/hooks/useWithdrawals';
import { spotAsset } from '@/lib/types/market';
import { sameAddress } from '@/lib/utils/address';
import { GAS_TOPUP_HYPE } from '@/lib/vaults/leader';
import { addGasAndFinish, type PayState } from '@/lib/vaults/unpaid';
import { holdState, nextWithdrawStep, roundCalls, type HoldState, type WithdrawStep } from '@/lib/vaults/withdrawSteps';

export type WithdrawItem = {
  row: WithdrawalRow;
  step: WithdrawStep;
  /** What its payment waits for (lib/vaults/unpaid): paid, covered by the vault's free USDC, gas, or in transit. */
  pay: PayState;
  /** The current closing round has gone out in full. */
  roundSent: boolean;
  /** Closes of the current round sent so far and the assets the vault holds (strict vaults; null when unknown). */
  sent: number | null;
  total: number | null;
  /** Calls the rest of the round still takes. */
  callsLeft: number | null;
  /** Strict vaults: USDC held back for its closes until measured, what an unmeasured round keeps, and the state. */
  held: bigint;
  keep: bigint;
  hold: HoldState;
  /** Another withdrawal's round holds the closing-cost measurement: USDC from HyperCore and other rounds wait. */
  measuringOther: boolean;
  /** A refund of held-back closing cost (a record with no shares of its own). */
  refund: boolean;
  /** The page moves it on by itself (started here, or resumed); otherwise it waits for Resume. */
  auto: boolean;
};

const PER_CALL = Number(vaultConstants.CLOSES_PER_CALL);

/** The gas top-up the finish sends (wei): GAS_TOPUP_HYPE, about 500 transfers. */
export const GAS_TOPUP_WEI = parseEther(String(GAS_TOPUP_HYPE));

/**
 * The connected wallet's withdrawals from `vault` that are not finished, and the browser-side driver that finishes
 * them: every state is read from the contract (withdrawal, closedInRound, closeCost, measuring, cumPaid, the vault's
 * USDC), so a closed tab
 * finds the same place again and offers Resume. A withdrawal started on this page, or resumed, moves on by itself:
 * the page asks the wallet for each processWithdrawal as it falls due (one prompt per call; no server, no keeper).
 * A withdrawal waiting for the vault's HyperCore gas is finished in two calls (`finishWithGas`): HYPE in, then the
 * process call once it is confirmed.
 */
export function useWithdrawFlow(vault: Address, nextWithdrawalId: bigint | undefined, user: Address | undefined) {
  const actions = useVaultActions(vault);
  const openMarkets = useOpenMarkets(vault);
  const tunables = usePlatformTunables();
  const rows = useWithdrawals(vault, nextWithdrawalId);
  const now = useNow(1_000);
  const [auto, setAuto] = useState<ReadonlySet<string>>(new Set());
  const lastSent = useRef(new Map<string, number>());
  const asked = useRef(new Set<string>());
  const [withdrawn, setWithdrawn] = useWithdrawnVaults();

  const mine = useMemo(() => rows.filter((row) => sameAddress(row.owner, user)), [rows, user]);
  const rounds = useReadContracts({
    contracts: mine.map(
      (row) => ({ address: vault, abi: openVaultAbi, functionName: 'closedInRound', args: [row.id, 0] }) as const,
    ),
    query: { enabled: mine.length > 0, refetchInterval: 3_000 },
  });
  // Strict mode: what each withdrawal holds back for its closes, and whose round holds the measurement.
  const costs = useReadContracts({
    contracts: mine.map(
      (row) => ({ address: vault, abi: openVaultAbi, functionName: 'closeCost', args: [row.id] }) as const,
    ),
    query: { enabled: mine.length > 0, refetchInterval: 3_000 },
  });
  const measuring = useReadContract({
    address: vault,
    abi: openVaultAbi,
    functionName: 'measuring',
    query: { enabled: mine.length > 0, refetchInterval: 3_000 },
  });
  const costOf = (row: WithdrawalRow) => costs.data?.[mine.indexOf(row)]?.result;
  const open = mine.filter((row, i) => {
    const sent = rounds.data?.[i]?.result?.[1];
    return !row.paid || sent === false || (costOf(row)?.held ?? 0n) > 0n;
  });
  const roundSent = (row: WithdrawalRow) => {
    const i = mine.indexOf(row);
    return rounds.data?.[i]?.result?.[1] ?? true;
  };

  // The assets a strict round walks: the active perps and the tracked tokens (spot tokens as 10000 + spot index).
  const active = useReadContract({
    address: vault,
    abi: openVaultAbi,
    functionName: 'activeMarkets',
    args: [0],
    query: { enabled: open.length > 0, refetchInterval: 5_000 },
  });
  const lists = useReadContract({
    address: vault,
    abi: openVaultAbi,
    functionName: 'lists',
    query: { enabled: open.length > 0, staleTime: 30_000 },
  });
  const assets = useMemo(() => {
    const perps = active.data?.[0] ?? [];
    const spots = (lists.data?.[2] ?? []).map((s) => spotAsset(Number(s.spotIndex)));
    return [...perps.map(Number), ...spots];
  }, [active.data, lists.data]);
  const current = open.find((row) => !roundSent(row));
  const closed = useReadContracts({
    contracts: current
      ? assets.map(
          (asset) =>
            ({ address: vault, abi: openVaultAbi, functionName: 'closedInRound', args: [current.id, asset] }) as const,
        )
      : [],
    query: { enabled: Boolean(current) && assets.length > 0, refetchInterval: 3_000 },
  });

  // The vault's free USDC, its cumPaid, its HyperCore gas and the wallet's HYPE: what each payment waits for.
  const pay = usePayState(vault, open.length > 0);
  const { cash, cumPaid, stateOf } = pay;

  const items = useMemo<WithdrawItem[]>(() => {
    if (cumPaid === undefined || !tunables) return [];
    return open
      .slice()
      .reverse()
      .map((row) => {
        const key = row.id.toString();
        const cost = costOf(row);
        const held = cost?.held ?? 0n;
        const holder = measuring.data ?? 0n;
        const hold = holdState({ id: row.id, held, sentBlock: cost?.sentBlock ?? 0n, measuring: holder });
        const progress = { ...row, roundSent: roundSent(row), held, hold };
        const step = nextWithdrawStep({
          withdrawal: progress,
          now,
          cash,
          cumPaid,
          lastSent: lastSent.current.get(key) ?? 0,
          retryDelay: tunables.closeRetryDelay,
          creditBlocks: tunables.coreCreditBlocks,
        });
        const isCurrent = current?.id === row.id && closed.data;
        const sent = isCurrent
          ? closed.data!.filter((r) => r.status === 'success' && Number(r.result[0]) === row.round).length
          : null;
        const calls = sent !== null ? roundCalls({ assets: assets.length, sent, perCall: PER_CALL }) : null;
        return {
          row,
          step,
          pay: stateOf(row) ?? 'transit',
          roundSent: progress.roundSent,
          sent,
          total: isCurrent ? assets.length : null,
          callsLeft: calls?.calls ?? null,
          held,
          keep: BigInt(cost?.keep ?? 0n),
          hold,
          measuringOther: holder !== 0n && holder !== row.id + 1n,
          refund: row.shares === 0n,
          auto: auto.has(key),
        };
      });
  }, [
    open,
    now,
    cash,
    cumPaid,
    stateOf,
    tunables,
    closed.data,
    assets.length,
    auto,
    current,
    costs.data,
    measuring.data,
  ]);

  const send = useCallback(
    async (item: WithdrawItem) => {
      if (item.step.kind !== 'send') return;
      const key = item.row.id.toString();
      asked.current.add(item.step.key);
      lastSent.current.set(key, now);
      await actions.processWithdrawal(item.row.id, openMarkets);
    },
    [actions, openMarkets, now],
  );

  // Each due call of an automatic withdrawal is asked for once; a declined prompt leaves the button. One waiting for
  // gas is not asked for: a process call without HYPE on the account brings nothing (the finish adds it first).
  useEffect(() => {
    if (actions.pending) return;
    const due = items.find(
      (item) => item.auto && item.pay !== 'gas' && item.step.kind === 'send' && !asked.current.has(item.step.key),
    );
    if (due) void send(due);
  }, [items, actions.pending, send]);

  /**
   * The gas case: HYPE to the vault's HyperCore account, then (once confirmed) the process call for this withdrawal.
   * Two wallet prompts; nothing after a top-up that failed or was refused.
   */
  const finishWithGas = useCallback(
    async (item: WithdrawItem) => {
      lastSent.current.set(item.row.id.toString(), now);
      return addGasAndFinish(actions, { id: item.row.id, markets: openMarkets, topUp: GAS_TOPUP_WEI });
    },
    [actions, openMarkets, now],
  );

  /** Follow a withdrawal just made on this page (from its receipt), and remember the vault for the portfolio. */
  const startFrom = useCallback(
    (receipt: TransactionReceipt) => {
      const [made] = parseEventLogs({ abi: openVaultAbi, logs: receipt.logs, eventName: 'Withdrawn' });
      if (!made) return;
      const key = (made.args.id as bigint).toString();
      lastSent.current.set(key, now);
      setAuto((set) => new Set(set).add(key));
      if (user) {
        const wallet = user.toLowerCase();
        const list = withdrawn[wallet] ?? [];
        if (!list.includes(vault.toLowerCase()))
          setWithdrawn({ ...withdrawn, [wallet]: [...list, vault.toLowerCase()].slice(-20) });
      }
    },
    [now, user, vault, withdrawn, setWithdrawn],
  );

  /** Resume a withdrawal found unfinished (the tab was closed): automatic from here, and the due call now. */
  const resume = useCallback(
    (item: WithdrawItem) => {
      setAuto((set) => new Set(set).add(item.row.id.toString()));
      if (item.step.kind === 'send') void send(item);
    },
    [send],
  );

  return {
    items,
    startFrom,
    resume,
    send,
    finishWithGas,
    walletHype: pay.walletHype,
    pending: actions.pending,
    error: actions.error,
  };
}
