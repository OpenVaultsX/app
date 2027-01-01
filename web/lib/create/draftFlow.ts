import { BaseError, encodeFunctionData, type Address, type Hash, type Hex } from 'viem';
import type { Config } from 'wagmi';
import {
  getAccount,
  getCapabilities,
  readContract,
  sendCalls,
  simulateContract,
  waitForCallsStatus,
} from 'wagmi/actions';

import { chain } from '@/lib/config/network';
import { OpenVault } from '@/lib/contracts';
import { bundlingOf, isBundleUnsupported, type Bundling } from '@/lib/contracts/bundles';
import { isUserRejection } from '@/lib/contracts/rejection';
import { decodeRevert } from '@/lib/contracts/revert';
import { writeContract } from '@/lib/contracts/write';
import { batchesLeft, listingLimit, packCalls, startLimit } from '@/lib/create/draftPlan';
import { sameAddress } from '@/lib/utils/address';
import { shortAddress } from '@/lib/utils/format';

import { systemClock, type Clock, type TxRunner } from './createFlow';

/**
 * A public vault's draft, for its leader: the remaining steps, each sent as it fits a small block: every
 * `listMarkets` batch left, then `start`. A wallet with EIP-5792 bundles gets fewer confirmations
 * (lib/contracts/bundles); without it, one transaction per step. Every tick is read back from the chain, so trying
 * again starts where it stopped, here or after a reload.
 *
 * A plain module, no React: `draftFlow(deps)` holds where the setup is (`DraftState`) and what it touches comes in
 * `deps`; lib/hooks/useDraftSetup reads the draft and the list and renders this state.
 *
 * States: idle (`waits` null) ─run→ check (the chain reads, the allowlist per batch) → [wallet ─sent→ network] per
 * batch or bundle → deposit (the start waits for the seed) → wallet ─sent→ network → finished (not a draft any more);
 * any step ─halt→ idle with a halt (declined, failed, notAllowed) at that step.
 */

/** How long the start waits for the seed to reach the vault's Hyperliquid account; it takes a few seconds. */
const SEED_TIMEOUT_MS = 90_000;
const SEED_POLL_MS = 2_000;
/** How long a bundle the wallet took is waited for. */
const BUNDLE_TIMEOUT_MS = 5 * 60_000;

/** Where the setup of a draft is: a batch of the plan (its place in `batches`) or the start. */
export type DraftAt = { step: 'markets'; batch: number } | { step: 'start' };

/** What it waits for: the chain reads before anything is asked, the wallet, the block, or the seed on Hyperliquid
 *  (the start waits for it). */
export type DraftWaits = 'check' | 'wallet' | 'network' | 'deposit';

/** Why it stands still. */
export type DraftHalt =
  | { kind: 'declined'; at: DraftAt }
  | { kind: 'failed'; at: DraftAt; reason: string }
  /** The platform no longer allows this market (`MarketNotAllowed`): its batch cannot go through. */
  | { kind: 'notAllowed'; at: DraftAt; asset: number };

export type DraftState = {
  at: DraftAt | null;
  waits: DraftWaits | null;
  halt: DraftHalt | null;
  /** How the wallet takes bundles, once asked. */
  bundling: Bundling | null;
};

export const IDLE_DRAFT: DraftState = { at: null, waits: null, halt: null, bundling: null };

/** The words the setup puts in a halt (the screen's translations). */
export type DraftText = {
  switched(address: string): string;
  /** A custom error by name, in words. */
  revert(name: string): string;
  failed(): string;
};

export type DraftFlowDeps = {
  /** wagmi's config: the chain reads and the wallet. */
  config: Config;
  vault: () => Address | undefined;
  leader: () => Address | undefined;
  /** The batches as kept now (lib/create/draftStore): a step may start in the same moment the vault's plan was kept. */
  planned: () => number[][];
  tx: TxRunner;
  /** The Terms gate: true once the wallet has signed them. */
  ensureAccepted: () => Promise<boolean>;
  /** Refreshes every cached read. */
  invalidate: () => Promise<unknown>;
  /** The draft is started: the kept list goes, the page reads again. */
  finished: () => Promise<void>;
  /** After each go, the listed markets are read again. */
  refresh: () => void;
  text: DraftText;
  clock?: Clock;
};

type Call = { to: Address; data: Hex };

export function draftFlow(deps: DraftFlowDeps) {
  const { config } = deps;
  const clock = deps.clock ?? systemClock;
  // Read at each use: the screen hands over its latest runner and words.
  const tx = () => deps.tx;
  const text = () => deps.text;

  let state: DraftState = IDLE_DRAFT;
  const listeners = new Set<(state: DraftState) => void>();
  const set = (patch: Partial<DraftState>) => {
    state = { ...state, ...patch };
    listeners.forEach((listener) => listener(state));
  };
  const setAt = (at: DraftAt) => set({ at });
  const setWaits = (waits: DraftWaits | null) => set({ waits });
  const setHalt = (halt: DraftHalt | null) => set({ halt });

  let busy = false;
  /** A wallet that refused a bundle as unsupported is not asked for one again on this page. */
  let noBundles = false;
  let here = true;

  const listCall = (vault: Address, markets: readonly number[]) =>
    ({
      address: vault,
      abi: OpenVault.listMarkets,
      functionName: 'listMarkets',
      args: [markets],
      chainId: chain.id,
    }) as const;
  const startCall = (vault: Address) =>
    ({ address: vault, abi: OpenVault.start, functionName: 'start', chainId: chain.id }) as const;
  const encoded = (vault: Address, markets: readonly number[] | null): Call => ({
    to: vault,
    data: markets
      ? encodeFunctionData({ abi: OpenVault.listMarkets, functionName: 'listMarkets', args: [markets] })
      : encodeFunctionData({ abi: OpenVault.start, functionName: 'start' }),
  });

  /** What the chain says now, not what a query kept. */
  const readChain = async (vault: Address) => {
    const [isDraft, [markets]] = await Promise.all([
      readContract(config, { address: vault, abi: OpenVault.draft, functionName: 'draft', chainId: chain.id }),
      readContract(config, { address: vault, abi: OpenVault.lists, functionName: 'lists', chainId: chain.id }),
    ]);
    return { isDraft, listed: new Set(markets.map(Number)) };
  };

  const reason = (cause: unknown): string => {
    const revert = decodeRevert(cause);
    if (revert) return text().revert(revert.name);
    return cause instanceof BaseError ? cause.shortMessage : cause instanceof Error ? cause.message : text().failed();
  };

  /** Why the contract would refuse a batch now: null when it would not. */
  const refusal = async (
    vault: Address,
    leader: Address,
    markets: readonly number[],
    where: DraftAt,
  ): Promise<DraftHalt | null> => {
    const refused = await simulateContract(config, { ...listCall(vault, markets), account: leader }).then(
      () => null,
      (cause: unknown) => cause,
    );
    if (refused === null) return null;
    const revert = decodeRevert(refused);
    if (revert?.name === 'MarketNotAllowed') return { kind: 'notAllowed', at: where, asset: Number(revert.args[0]) };
    return { kind: 'failed', at: where, reason: reason(refused) };
  };

  /** The start waits until the seed is on Hyperliquid and the creation's block is past (H-9): until then the
   *  contract refuses it. Null when it would go through, else the reason it still refuses. */
  const seedLanded = async (vault: Address, leader: Address): Promise<string | null> => {
    const until = clock.now() + SEED_TIMEOUT_MS;
    for (;;) {
      const refused = await simulateContract(config, { ...startCall(vault), account: leader }).then(
        () => null,
        (cause: unknown) => cause,
      );
      if (refused === null || decodeRevert(refused)?.name === 'AlreadyStarted') return null;
      if (clock.now() > until || !here) return reason(refused);
      await new Promise((resolve) => clock.setTimeout(() => resolve(undefined), SEED_POLL_MS));
    }
  };

  /** One transaction: false when it did not go through, with the halt set. */
  const send = async (where: DraftAt, write: () => Promise<Hash>): Promise<boolean> => {
    setAt(where);
    setWaits('wallet');
    let isSent = false;
    const receipt = await tx().run(async () => {
      const hash = await write();
      isSent = true;
      setWaits('network');
      return hash;
    });
    if (receipt) return true;
    const error = tx().lastError();
    setHalt(
      !isSent && (!error || tx().declined())
        ? { kind: 'declined', at: where }
        : { kind: 'failed', at: where, reason: error ?? text().failed() },
    );
    return false;
  };

  /** Bundles of calls, each one confirmation. 'fallback': the wallet takes no bundles after all. */
  const sendBundles = async (leader: Address, bundles: { at: DraftAt; calls: Call[]; atomic: boolean }[]) => {
    for (const bundle of bundles) {
      setAt(bundle.at);
      setWaits('wallet');
      try {
        const { id } = await sendCalls(config, {
          account: leader,
          chainId: chain.id,
          calls: bundle.calls,
          forceAtomic: bundle.atomic,
        });
        setWaits('network');
        const status = await waitForCallsStatus(config, { id, timeout: BUNDLE_TIMEOUT_MS });
        await deps.invalidate();
        if (status.status !== 'success') return 'failed' as const;
      } catch (cause) {
        if (isBundleUnsupported(cause)) {
          noBundles = true;
          return 'fallback' as const;
        }
        setHalt(
          isUserRejection(cause)
            ? { kind: 'declined', at: bundle.at }
            : { kind: 'failed', at: bundle.at, reason: reason(cause) },
        );
        return 'halted' as const;
      }
    }
    return 'done' as const;
  };

  /** The steps that are left, from what the chain says: the batches unless `skip`, then the start. */
  const steps = async (vault: Address, leader: Address, skip: boolean) => {
    const first: DraftAt = { step: 'start' };
    if (!sameAddress(getAccount(config).address, leader)) {
      setHalt({ kind: 'failed', at: first, reason: text().switched(shortAddress(leader)) });
      return;
    }
    if (!(await deps.ensureAccepted())) return setHalt({ kind: 'declined', at: first });
    setWaits('check');
    let chainNow = await readChain(vault);
    if (!chainNow.isDraft) return deps.finished();

    const todo = skip ? [] : batchesLeft(deps.planned(), chainNow.listed);
    // Each batch is checked against the platform's allowlist of this moment before the wallet is asked for anything.
    for (const batch of todo) {
      const where: DraftAt = { step: 'markets', batch: batch.index };
      setAt(where);
      const refused = await refusal(vault, leader, batch.markets, where);
      if (refused) return setHalt(refused);
    }

    let way: Bundling = 'none';
    if (todo.length && !noBundles) {
      way = bundlingOf(await getCapabilities(config, { account: leader, chainId: chain.id }).catch(() => undefined));
      set({ bundling: way });
    }
    if (way === 'atomic') {
      // One transaction per bundle: the start goes with the last listing when the seed is there and it fits.
      setAt({ step: 'start' });
      setWaits('deposit');
      const ready = (await seedLanded(vault, leader)) === null;
      const calls = [
        ...todo.map((batch) => ({
          limit: listingLimit(batch.markets),
          call: { at: { step: 'markets', batch: batch.index } as DraftAt, call: encoded(vault, batch.markets) },
        })),
        ...(ready
          ? [{ limit: startLimit, call: { at: { step: 'start' } as DraftAt, call: encoded(vault, null) } }]
          : []),
      ];
      const outcome = await sendBundles(
        leader,
        packCalls(calls).map((bundle) => ({ at: bundle[0].at, calls: bundle.map((c) => c.call), atomic: true })),
      );
      if (outcome === 'halted') return;
    } else if (way === 'calls' && todo.length > 1) {
      // Every listing after one confirmation, each its own transaction; the start follows once they are all in.
      const outcome = await sendBundles(leader, [
        {
          at: { step: 'markets', batch: todo[0].index },
          calls: todo.map((batch) => encoded(vault, batch.markets)),
          atomic: false,
        },
      ]);
      if (outcome === 'halted') return;
    }

    // One transaction per step for whatever is left: all of it without bundles, a bundle's failed part with them.
    chainNow = await readChain(vault);
    if (!chainNow.isDraft) return deps.finished();
    for (const batch of skip ? [] : batchesLeft(deps.planned(), chainNow.listed)) {
      const where: DraftAt = { step: 'markets', batch: batch.index };
      // Checked again: a bundle's call may have failed on a market the platform delisted meanwhile.
      const refused = await refusal(vault, leader, batch.markets, where);
      if (refused) return setHalt(refused);
      if (!(await send(where, () => writeContract(config, { ...listCall(vault, batch.markets), account: leader })))) {
        // A market the platform delisted since the check says so by name.
        const after = await refusal(vault, leader, batch.markets, where);
        if (after?.kind === 'notAllowed') setHalt(after);
        return;
      }
    }

    const start: DraftAt = { step: 'start' };
    setAt(start);
    setWaits('deposit');
    const notYet = await seedLanded(vault, leader);
    if (notYet !== null) return setHalt({ kind: 'failed', at: start, reason: notYet });
    if (!(await send(start, () => writeContract(config, { ...startCall(vault), account: leader })))) return;
    chainNow = await readChain(vault);
    if (!chainNow.isDraft) await deps.finished();
  };

  /** Every step that is left (`skip`: the start alone, the list fixed as it is). */
  const go = async (skip: boolean) => {
    const vault = deps.vault();
    const leader = deps.leader();
    if (!vault || !leader || busy) return;
    busy = true;
    setHalt(null);
    try {
      await steps(vault, leader, skip);
    } catch (cause) {
      // A chain read that did not answer: nothing was asked of the wallet for it.
      setHalt({ kind: 'failed', at: { step: 'start' }, reason: reason(cause) });
    } finally {
      busy = false;
      setWaits(null);
      deps.refresh();
    }
  };

  return {
    state: () => state,
    subscribe(listener: (state: DraftState) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    attach() {
      here = true;
    },
    detach() {
      here = false;
    },
    run: () => go(false),
    startNow: () => go(true),
    dismiss: () => setHalt(null),
  };
}

export type DraftFlow = ReturnType<typeof draftFlow>;
