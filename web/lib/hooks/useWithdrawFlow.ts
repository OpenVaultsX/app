'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { parseEther, parseEventLogs, type Address, type TransactionReceipt } from 'viem';
import { useBlockNumber, useReadContract } from 'wagmi';

import { chain } from '@/lib/config/network';
import { openVaultAbi } from '@/lib/contracts';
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
import { addGasAndFinish, type PayState } from '@/lib/vaults/unpaid';
import { nextWithdrawStep, resolutionOf, roundCalls, widerBand, type WithdrawStep } from '@/lib/vaults/withdrawSteps';

export type WithdrawItem = {
  row: WithdrawalRow;
  step: WithdrawStep;
  /** What its payment waits for (lib/vaults/unpaid): paid, covered by the vault's free USDC, gas, or in transit. */
  pay: PayState;
  /** Its closing round has gone out in full (or it had none to send). */
  roundSent: boolean;
  /** Markets of its round sent so far and the markets the vault holds (public vaults; null when unknown). */
  sent: number | null;
  total: number | null;
  /** Calls the rest of the round still takes. */
  callsLeft: number | null;
  /** Another withdrawal's round is partly out: each call for this one sends that round's next chunk first. */
  otherRound: boolean;
  /** Its round waits for a request ahead whose closes are out or not read yet (closes go out in request order, one
   *  withdrawal's at a time); any processWithdrawal once that one has landed sends it. */
  queued: boolean;
  /** How it ended once resolved (withdrawSteps.resolutionOf): filled, partly filled, or cancelled (nothing filled
   *  within its band, every share back). Null before. */
  outcome: 'filled' | 'partial' | 'cancelled' | null;
  /** After a cancel: the band to try again with (bps), null when it was already at the widest. */
  wider: number | null;
  /** The page moves it on by itself (started here, or resumed); otherwise it waits for Resume. */
  auto: boolean;
};

const PER_CALL = Number(vaultConstants.CLOSES_PER_CALL);
const MAX_BAND = Number(vaultConstants.MAX_WITHDRAW_SLIPPAGE_BPS);

/** The gas top-up the finish sends (wei): GAS_TOPUP_HYPE, about 500 transfers. */
export const GAS_TOPUP_WEI = parseEther(String(GAS_TOPUP_HYPE));

/** `WithdrawalResolved` events in a receipt: each withdrawal's id and the part of its closes that filled (bps). */
function resolvedIn(receipt: TransactionReceipt): [string, number][] {
  return parseEventLogs({ abi: openVaultAbi, logs: receipt.logs, eventName: 'WithdrawalResolved' }).map((log) => [
    (log.args.id as bigint).toString(),
    Number(log.args.filledBps),
  ]);
}

/**
 * The connected wallet's withdrawals from `vault` that are not finished, and the browser-side driver that finishes
 * them: every state is read from the contract (withdrawal, openRound, cumPaid, the vault's USDC, the block number),
 * so a closed tab finds the same place again and offers Resume. A withdrawal started on this page, or resumed, moves
 * on by itself: the page asks the wallet for each processWithdrawal as it falls due (one prompt per call; no server,
 * no keeper). A withdrawal waiting for the vault's HyperCore gas is finished in two calls (`finishWithGas`): HYPE in,
 * then the process call once it is confirmed. One that ended cancelled (its closes did not fill within its band)
 * stays listed with the band to try again with (`retryBand`, which the ticket picks up).
 */
export function useWithdrawFlow(vault: Address, nextWithdrawalId: bigint | undefined, user: Address | undefined) {
  const actions = useVaultActions(vault);
  const tunables = usePlatformTunables();
  const rows = useWithdrawals(vault, nextWithdrawalId);
  const now = useNow(1_000);
  const [auto, setAuto] = useState<ReadonlySet<string>>(new Set());
  // Withdrawals seen unfinished in this session: a finished one stays listed with its outcome until the page reloads.
  const [tracked, setTracked] = useState<ReadonlySet<string>>(new Set());
  // `WithdrawalResolved.filledBps` of the withdrawals whose resolution this page saw land (its own receipts).
  const [filled, setFilled] = useState<ReadonlyMap<string, number>>(new Map());
  const [retryBand, setRetryBand] = useState<number | null>(null);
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
  // The strict round partly out (withdrawal id + 1; 0: none) and how far its calls have walked the markets.
  const round = useReadContract({
    address: vault,
    abi: openVaultAbi,
    functionName: 'openRound',
    query: { enabled: live, refetchInterval: 3_000 },
  });
  const block = useBlockNumber({ chainId: chain.id, query: { enabled: live, refetchInterval: 2_000 } });

  // The markets a strict round walks: the active perps and the tracked tokens (spot tokens as 10000 + spot index).
  const active = useReadContract({
    address: vault,
    abi: openVaultAbi,
    functionName: 'activeMarkets',
    args: [0],
    query: { enabled: live, refetchInterval: 5_000 },
  });
  const lists = useReadContract({
    address: vault,
    abi: openVaultAbi,
    functionName: 'lists',
    query: { enabled: live, staleTime: 30_000 },
  });
  const total = useMemo(() => {
    const perps = active.data?.[0] ?? [];
    const spots = (lists.data?.[2] ?? []).map((s) => spotAsset(Number(s.spotIndex)));
    return perps.length + spots.length;
  }, [active.data, lists.data]);

  // The vault's free USDC, its cumPaid, its HyperCore gas and the wallet's HYPE: what each payment waits for.
  const pay = usePayState(vault, live);
  const { cash, cumPaid, stateOf } = pay;

  const items = useMemo<WithdrawItem[]>(() => {
    if (cumPaid === undefined || !tunables) return [];
    const [openId, perpsWalked, spotsWalked] = round.data ?? [0n, 0, 0];
    return open
      .slice()
      .reverse()
      .map((row) => {
        const key = row.id.toString();
        const step = nextWithdrawStep({
          withdrawal: row,
          now,
          block: block.data ?? 0n,
          cash,
          cumPaid,
          lastSent: lastSent.current.get(key) ?? 0,
          creditBlocks: tunables.coreCreditBlocks,
        });
        const roundSent = !row.closes || row.sentBlock !== 0n;
        const isOpen = openId === row.id + 1n;
        const sent = isOpen ? perpsWalked + spotsWalked : null;
        const calls = sent !== null ? roundCalls({ assets: total, sent, perCall: PER_CALL }) : null;
        const outcome = resolutionOf(row, filled.get(key));
        return {
          row,
          step,
          pay: stateOf(row) ?? 'transit',
          roundSent,
          sent,
          total: isOpen ? total : null,
          callsLeft: calls?.calls ?? null,
          otherRound: !roundSent && openId !== 0n && !isOpen,
          queued: !roundSent && rows.some((r) => r.id < row.id && !r.resolved),
          outcome,
          wider: outcome === 'cancelled' ? widerBand(row.maxSlippageBps, MAX_BAND) : null,
          auto: auto.has(key),
        };
      });
  }, [open, rows, now, block.data, cash, cumPaid, stateOf, tunables, round.data, total, auto, filled]);

  const noteResolved = useCallback((receipt: TransactionReceipt) => {
    const seen = resolvedIn(receipt);
    if (seen.length) setFilled((map) => new Map([...map, ...seen]));
  }, []);

  const send = useCallback(
    async (item: WithdrawItem) => {
      if (item.step.kind !== 'send') return;
      const key = item.row.id.toString();
      asked.current.add(item.step.key);
      lastSent.current.set(key, now);
      const receipt = await actions.processWithdrawal(item.row.id);
      if (receipt) noteResolved(receipt);
    },
    [actions, now, noteResolved],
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
      return addGasAndFinish(actions, { id: item.row.id, topUp: GAS_TOPUP_WEI });
    },
    [actions, now],
  );

  /** Follow a withdrawal just made on this page (from its receipt), and remember the vault for the portfolio. */
  const startFrom = useCallback(
    (receipt: TransactionReceipt) => {
      const [made] = parseEventLogs({ abi: openVaultAbi, logs: receipt.logs, eventName: 'Withdrawn' });
      if (!made) return;
      const key = (made.args.id as bigint).toString();
      lastSent.current.set(key, now);
      setAuto((set) => new Set(set).add(key));
      setTracked((set) => new Set(set).add(key));
      setRetryBand(null);
      noteResolved(receipt);
      if (user) {
        const wallet = user.toLowerCase();
        const list = withdrawn[wallet] ?? [];
        if (!list.includes(vault.toLowerCase()))
          setWithdrawn({ ...withdrawn, [wallet]: [...list, vault.toLowerCase()].slice(-20) });
      }
    },
    [now, user, vault, withdrawn, setWithdrawn, noteResolved],
  );

  /** Resume a withdrawal found unfinished (the tab was closed): automatic from here, and the due call now. */
  const resume = useCallback(
    (item: WithdrawItem) => {
      setAuto((set) => new Set(set).add(item.row.id.toString()));
      if (item.step.kind === 'send') void send(item);
    },
    [send],
  );

  /** Take a finished withdrawal off the list. */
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
    /** The band a cancelled withdrawal's "try again" asks the ticket to start from (bps), until the next withdraw. */
    retryBand,
    setRetryBand,
    walletHype: pay.walletHype,
    pending: actions.pending,
    error: actions.error,
  };
}
