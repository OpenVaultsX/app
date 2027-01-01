'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { parseEther, parseEventLogs, type Address, type TransactionReceipt } from 'viem';
import { useBlockNumber, useReadContract, useReadContracts } from 'wagmi';

import { chain } from '@/lib/config/network';
import { useCloseBase } from '@/lib/hooks/useCloseBase';
import { useCloseList } from '@/lib/hooks/useCloseList';
import { OpenVault } from '@/lib/contracts';
import { vaultConstants } from '@/lib/contracts/generated/constants';
import { useNow } from '@/lib/hooks/useNow';
import { usePayState } from '@/lib/hooks/usePayState';
import { usePlatformTunables } from '@/lib/hooks/usePlatformTunables';
import { useWithdrawnVaults } from '@/lib/hooks/useStored';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import { useWithdrawals, type WithdrawalRow } from '@/lib/hooks/useWithdrawals';
import { spotAsset } from '@/lib/types/market';
import { sameAddress } from '@/lib/utils/address';
import { GAS_TOPUP_HYPE } from '@/lib/vaults/leader';
import { payment, valueOf } from '@/lib/vaults/math';
import { needThrough } from '@/lib/vaults/quotes';
import { addGasAndFinish, type PayState } from '@/lib/vaults/unpaid';
import { nextWithdrawStep, roundCalls, type WithdrawStep } from '@/lib/vaults/withdrawSteps';

export type WithdrawItem = {
  row: WithdrawalRow;
  step: WithdrawStep;
  /** The vault is stopped: the shares still waiting are paid with the distribution, as every holder's. */
  stopped: boolean;
  /** What the shares still waiting would be paid at today's exit price (USDC), after the performance fee, the close
   *  fee and the round fee once a round went out for it (`payment`): an estimate, paid at the price when paid. */
  estimate: bigint;
  /** What its payment waits for (lib/vaults/unpaid): paid, covered by the vault's free USDC, gas, or in transit. */
  pay: PayState;
  /** A public vault's closing round is partly out: each call sends its next chunk. */
  roundOpen: boolean;
  /** Markets of that round sent so far and the markets the vault holds (public vaults; null when no round is out). */
  sent: number | null;
  total: number | null;
  /** Calls the rest of the round still takes. */
  callsLeft: number | null;
  /** Its place in the queue: unpaid withdrawals ahead of it. */
  ahead: number;
  /** The page moves it on by itself (started here, or resumed); otherwise it waits for Resume. */
  auto: boolean;
};

const PER_CALL = Number(vaultConstants.CLOSES_PER_CALL);

/** The gas top-up the finish sends (wei): GAS_TOPUP_HYPE, about 500 transfers. */
export const GAS_TOPUP_WEI = parseEther(String(GAS_TOPUP_HYPE));

/**
 * The connected wallet's withdrawals from `vault` that are not paid, and the browser-side driver that finishes them:
 * every state is read from the contract (withdrawal, openRound, lastRoundBlock, cumPaid, the vault's USDC, the block
 * number), so a closed tab finds the same place again and offers Resume. A withdrawal started on this page, or
 * resumed, moves on by itself: the page asks the wallet for each processWithdrawal as it falls due (one prompt per
 * call; no server, no keeper). A withdrawal waiting for the vault's HyperCore gas is finished in two calls
 * (`finishWithGas`): HYPE in, then the process call once it is confirmed. Nothing is fixed at the request: the shares
 * wait locked and each part is paid at the exit price of the call that pays it, less the platform's close fee and,
 * once a closing round went out for it, the round fee. Each process call lists the vault's open perps for the round
 * it may send (`useCloseList`; a public vault closes its own).
 */
export function useWithdrawFlow(vault: Address, nextWithdrawalId: bigint | undefined, user: Address | undefined) {
  const actions = useVaultActions(vault);
  const closeList = useCloseList(vault);
  // The vault's own factory's tunables (an earlier platform's vault reads its own).
  const factory = useReadContract({
    address: vault,
    abi: OpenVault.factory,
    functionName: 'factory',
    query: { staleTime: Infinity },
  });
  const tunables = usePlatformTunables(factory.data);
  const rows = useWithdrawals(vault, nextWithdrawalId);
  const now = useNow(1_000);
  const [auto, setAuto] = useState<ReadonlySet<string>>(new Set());
  // Withdrawals seen unpaid in this session: a paid one stays listed until the page reloads or it is hidden.
  const [tracked, setTracked] = useState<ReadonlySet<string>>(new Set());
  const lastSent = useRef(new Map<string, number>());
  const asked = useRef(new Set<string>());
  const [withdrawn, setWithdrawn] = useWithdrawnVaults();

  const mine = useMemo(() => rows.filter((row) => sameAddress(row.owner, user)), [rows, user]);
  const open = useMemo(() => mine.filter((row) => !row.paid || tracked.has(row.id.toString())), [mine, tracked]);
  useEffect(() => {
    const unpaid = mine.filter((row) => !row.paid).map((row) => row.id.toString());
    if (unpaid.some((id) => !tracked.has(id))) setTracked((set) => new Set([...set, ...unpaid]));
  }, [mine, tracked]);

  const live = open.some((row) => !row.paid);
  // The strict round partly out (its fraction; 0: none) and how far its calls have walked the markets; the block the
  // last round went out in full.
  const round = useReadContract({
    address: vault,
    abi: OpenVault.openRound,
    functionName: 'openRound',
    query: { enabled: live, refetchInterval: 3_000 },
  });
  const lastRound = useReadContract({
    address: vault,
    abi: OpenVault.lastRoundBlock,
    functionName: 'lastRoundBlock',
    query: { enabled: live, refetchInterval: 3_000 },
  });
  const block = useBlockNumber({ chainId: chain.id, query: { enabled: live, refetchInterval: 2_000 } });
  // After the emergency stop the queue pays nothing: the distribution pays the locked shares as their holders'.
  const emergency = useReadContract({
    address: vault,
    abi: OpenVault.emergency,
    functionName: 'emergency',
    query: { enabled: live, refetchInterval: 5_000 },
  });
  const stopped = emergency.data === true;

  // The markets a strict round walks: the active perps and the tracked tokens (spot tokens as 10000 + spot index).
  const active = useReadContract({
    address: vault,
    abi: OpenVault.activeMarkets,
    functionName: 'activeMarkets',
    args: [0],
    query: { enabled: live, refetchInterval: 5_000 },
  });
  const lists = useReadContract({
    address: vault,
    abi: OpenVault.lists,
    functionName: 'lists',
    query: { enabled: live, staleTime: 30_000 },
  });
  const total = useMemo(() => {
    const perps = active.data?.[0] ?? [];
    const spots = (lists.data?.[2] ?? []).map((s) => spotAsset(Number(s.spotIndex)));
    return perps.length + spots.length;
  }, [active.data, lists.data]);

  // The vault's free USDC, its exit price, its HyperCore gas and the wallet's HYPE: what each payment waits for.
  const pay = usePayState(vault, live);
  const { cash, pOut, stateOf } = pay;
  // What a payment's fees depend on: the vault's terms, the owner's entry price, the supply and the queue, and the
  // positions and tracked balances the fees are charged on.
  const terms = useReadContracts({
    contracts: [
      { address: vault, abi: OpenVault.performanceFeeBps, functionName: 'performanceFeeBps' },
      { address: vault, abi: OpenVault.closeFeeBps, functionName: 'closeFeeBps' },
      { address: vault, abi: OpenVault.leader, functionName: 'leader' },
      { address: vault, abi: OpenVault.feeRouter, functionName: 'feeRouter' },
      { address: vault, abi: OpenVault.totalSupply, functionName: 'totalSupply' },
      { address: vault, abi: OpenVault.lockedShares, functionName: 'lockedShares' },
      { address: vault, abi: OpenVault.entryPrice, functionName: 'entryPrice', args: [user ?? vault] },
    ],
    query: { enabled: live && Boolean(user), refetchInterval: 5_000 },
  });
  const notional = useCloseBase(vault, live);

  const items = useMemo<WithdrawItem[]>(() => {
    if (pOut === undefined || !tunables) return [];
    const read = <T>(i: number, fallback: T) =>
      terms.data?.[i]?.status === 'success' ? (terms.data[i].result as T) : fallback;
    const exempt = sameAddress(user, read<string>(2, '')) || sameAddress(user, read<string>(3, ''));
    const [fraction, perpsWalked, spotsWalked] = round.data ?? [0n, 0, 0];
    const roundOpen = fraction !== 0n;
    return open
      .slice()
      .reverse()
      .map((row) => {
        const key = row.id.toString();
        const need = needThrough(rows, row.id, pOut);
        const step: WithdrawStep = stopped
          ? { kind: 'done' }
          : nextWithdrawStep({
              withdrawal: { ...row, needThrough: need },
              now,
              block: block.data ?? 0n,
              cash,
              lastSent: lastSent.current.get(key) ?? 0,
              creditBlocks: tunables.coreCreditBlocks,
              lastRoundBlock: lastRound.data ?? 0n,
              roundOpen,
            });
        const sent = roundOpen ? perpsWalked + spotsWalked : null;
        const calls = sent !== null ? roundCalls({ assets: total, sent, perCall: PER_CALL }) : null;
        return {
          row,
          step,
          stopped,
          // Until the vault's terms are read: the shares at the exit price, before fees.
          estimate: !terms.data
            ? valueOf(row.unpaid, pOut)
            : payment({
                unpaid: row.unpaid,
                cash: valueOf(row.unpaid, pOut),
                pOut,
                entryPrice: read(6, 0n),
                exempt,
                performanceFeeBps: BigInt(read(0, 0)),
                closeFeeBps: BigInt(read(1, 0)),
                takerFeeBps: BigInt(tunables.takerFeeBps),
                notional,
                supply: read(4, 0n),
                locked: read(5, 0n),
                roundOut: (lastRound.data ?? 0n) >= row.requestedBlock,
              }).assets,
          pay: stateOf(row, need) ?? 'transit',
          roundOpen,
          sent,
          total: roundOpen ? total : null,
          callsLeft: calls?.calls ?? null,
          ahead: rows.filter((r) => r.id < row.id && !r.paid).length,
          auto: auto.has(key),
        };
      });
  }, [
    open,
    rows,
    now,
    block.data,
    cash,
    pOut,
    stateOf,
    tunables,
    round.data,
    lastRound.data,
    total,
    auto,
    stopped,
    terms.data,
    user,
    notional,
  ]);

  const send = useCallback(
    async (item: WithdrawItem) => {
      if (item.step.kind !== 'send') return;
      const key = item.row.id.toString();
      asked.current.add(item.step.key);
      lastSent.current.set(key, now);
      await actions.processWithdrawal(item.row.id, closeList);
    },
    [actions, now, closeList],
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
      return addGasAndFinish(actions, { id: item.row.id, topUp: GAS_TOPUP_WEI, markets: closeList });
    },
    [actions, now, closeList],
  );

  /** Follow a withdrawal just made on this page (from its receipt), and remember the vault for the portfolio. */
  const startFrom = useCallback(
    (receipt: TransactionReceipt) => {
      const [made] = parseEventLogs({ abi: OpenVault.Withdrawn, logs: receipt.logs, eventName: 'Withdrawn' });
      if (!made) return;
      const key = (made.args.id as bigint).toString();
      lastSent.current.set(key, now);
      setAuto((set) => new Set(set).add(key));
      setTracked((set) => new Set(set).add(key));
      if (user) {
        const wallet = user.toLowerCase();
        const list = withdrawn[wallet] ?? [];
        if (!list.includes(vault.toLowerCase()))
          setWithdrawn({ ...withdrawn, [wallet]: [...list, vault.toLowerCase()].slice(-20) });
      }
    },
    [now, user, vault, withdrawn, setWithdrawn],
  );

  /** Resume a withdrawal found unpaid (the tab was closed): automatic from here, and the due call now. */
  const resume = useCallback(
    (item: WithdrawItem) => {
      setAuto((set) => new Set(set).add(item.row.id.toString()));
      if (item.step.kind === 'send') void send(item);
    },
    [send],
  );

  /** Take a paid withdrawal off the list. */
  const dismiss = useCallback((item: WithdrawItem) => {
    const key = item.row.id.toString();
    setTracked((set) => {
      const next = new Set(set);
      next.delete(key);
      return next;
    });
  }, []);

  return {
    items,
    startFrom,
    resume,
    send,
    dismiss,
    finishWithGas,
    walletHype: pay.walletHype,
    pending: actions.pending,
    error: actions.error,
  };
}
