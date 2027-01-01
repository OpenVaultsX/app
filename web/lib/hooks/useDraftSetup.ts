'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { BaseError, encodeFunctionData, type Address, type Hash, type Hex } from 'viem';
import { useConfig, useReadContract } from 'wagmi';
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
import { dropDraft, dropMarket, loadDraft, type StoredDraft } from '@/lib/create/draftStore';
import { useTermsAcceptance } from '@/lib/hooks/useTermsAcceptance';
import { useTx } from '@/lib/hooks/useTx';
import { useVaultDraft } from '@/lib/hooks/useVaultDraft';
import { sameAddress } from '@/lib/utils/address';
import { shortAddress } from '@/lib/utils/format';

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

type Call = { to: Address; data: Hex };

/**
 * A public vault's draft, for its leader: what is listed (OpenVault.lists, read from the chain), what this browser
 * knows is still to list (lib/create/draftStore), and the remaining steps, each sent as it fits a small block:
 * every `listMarkets` batch left, then `start`. A wallet with EIP-5792 bundles gets fewer confirmations
 * (lib/contracts/bundles); without it, one transaction per step. Every tick is read back from the chain, so trying
 * again starts where it stopped, here or after a reload.
 */
export function useDraftSetup(vault: Address | undefined, leader: Address | undefined, onStarted?: () => void) {
  const t = useTranslations('Draft');
  const tt = useTranslations('Tx');
  const config = useConfig();
  const queryClient = useQueryClient();
  const tx = useTx();
  const { ensureAccepted } = useTermsAcceptance();
  const draft = useVaultDraft(vault);
  const lists = useReadContract({
    address: vault,
    abi: OpenVault.lists,
    functionName: 'lists',
    chainId: chain.id,
    query: { enabled: Boolean(vault), refetchInterval: draft.draft ? 15_000 : false },
  });
  const listed = useMemo(() => new Set((lists.data?.[0] ?? []).map(Number)), [lists.data]);

  const [stored, setStored] = useState<StoredDraft | null>(null);
  const reload = useCallback(() => setStored(vault && leader ? loadDraft(leader, vault) : null), [vault, leader]);
  useEffect(reload, [reload]);
  /** The batches as kept now: a step may start in the same moment the vault's plan was kept. */
  const planned = () => (vault && leader ? (loadDraft(leader, vault)?.batches ?? []) : []);

  const [at, setAt] = useState<DraftAt | null>(null);
  const [waits, setWaits] = useState<DraftWaits | null>(null);
  const [halt, setHalt] = useState<DraftHalt | null>(null);
  const [bundling, setBundling] = useState<Bundling | null>(null);
  const busy = useRef(false);
  /** A wallet that refused a bundle as unsupported is not asked for one again on this page. */
  const noBundles = useRef(false);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  const batches = stored?.batches ?? [];
  const left = batchesLeft(batches, listed);
  const chosen = stored?.markets ?? null;

  const listCall = (markets: readonly number[]) =>
    ({
      address: vault!,
      abi: OpenVault.listMarkets,
      functionName: 'listMarkets',
      args: [markets],
      chainId: chain.id,
    }) as const;
  const startCall = () =>
    ({ address: vault!, abi: OpenVault.start, functionName: 'start', chainId: chain.id }) as const;
  const encoded = (markets: readonly number[] | null): Call => ({
    to: vault!,
    data: markets
      ? encodeFunctionData({ abi: OpenVault.listMarkets, functionName: 'listMarkets', args: [markets] })
      : encodeFunctionData({ abi: OpenVault.start, functionName: 'start' }),
  });

  /** What the chain says now, not what a query kept. */
  const readChain = async () => {
    const [isDraft, [markets]] = await Promise.all([
      readContract(config, { address: vault!, abi: OpenVault.draft, functionName: 'draft', chainId: chain.id }),
      readContract(config, { address: vault!, abi: OpenVault.lists, functionName: 'lists', chainId: chain.id }),
    ]);
    return { isDraft, listed: new Set(markets.map(Number)) };
  };

  const reason = (cause: unknown): string => {
    const revert = decodeRevert(cause);
    if (revert)
      return tt.has(`errors.${revert.name}`)
        ? tt(`errors.${revert.name}`)
        : tt('errors.generic', { name: revert.name });
    return cause instanceof BaseError ? cause.shortMessage : cause instanceof Error ? cause.message : tt('failed');
  };

  /** Why the contract would refuse a batch now: null when it would not. */
  const refusal = async (markets: readonly number[], where: DraftAt): Promise<DraftHalt | null> => {
    const refused = await simulateContract(config, { ...listCall(markets), account: leader }).then(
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
  const seedLanded = async (): Promise<string | null> => {
    const until = Date.now() + SEED_TIMEOUT_MS;
    for (;;) {
      const refused = await simulateContract(config, { ...startCall(), account: leader }).then(
        () => null,
        (cause: unknown) => cause,
      );
      if (refused === null || decodeRevert(refused)?.name === 'AlreadyStarted') return null;
      if (Date.now() > until || !here.current) return reason(refused);
      await new Promise((resolve) => setTimeout(resolve, SEED_POLL_MS));
    }
  };

  /** One transaction: false when it did not go through, with the halt set. */
  const send = async (where: DraftAt, write: () => Promise<Hash>): Promise<boolean> => {
    setAt(where);
    setWaits('wallet');
    let isSent = false;
    const receipt = await tx.run(async () => {
      const hash = await write();
      isSent = true;
      setWaits('network');
      return hash;
    });
    if (receipt) return true;
    const error = tx.lastError();
    setHalt(
      !isSent && (!error || tx.declined())
        ? { kind: 'declined', at: where }
        : { kind: 'failed', at: where, reason: error ?? tt('failed') },
    );
    return false;
  };

  /** Bundles of calls, each one confirmation. 'fallback': the wallet takes no bundles after all. */
  const sendBundles = async (bundles: { at: DraftAt; calls: Call[]; atomic: boolean }[]) => {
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
        await queryClient.invalidateQueries();
        if (status.status !== 'success') return 'failed' as const;
      } catch (cause) {
        if (isBundleUnsupported(cause)) {
          noBundles.current = true;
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

  const finish = async () => {
    if (leader && vault) dropDraft(leader, vault);
    await Promise.all([draft.refetch(), lists.refetch(), queryClient.invalidateQueries()]);
    reload();
    onStarted?.();
  };

  /** The steps that are left, from what the chain says: the batches unless `skip`, then the start. */
  const steps = async (skip: boolean) => {
    const first: DraftAt = { step: 'start' };
    if (!sameAddress(getAccount(config).address, leader)) {
      setHalt({ kind: 'failed', at: first, reason: t('switched', { address: shortAddress(leader!) }) });
      return;
    }
    if (!(await ensureAccepted())) return setHalt({ kind: 'declined', at: first });
    setWaits('check');
    let chainNow = await readChain();
    if (!chainNow.isDraft) return finish();

    const todo = skip ? [] : batchesLeft(planned(), chainNow.listed);
    // Each batch is checked against the platform's allowlist of this moment before the wallet is asked for anything.
    for (const batch of todo) {
      const where: DraftAt = { step: 'markets', batch: batch.index };
      setAt(where);
      const refused = await refusal(batch.markets, where);
      if (refused) return setHalt(refused);
    }

    let way: Bundling = 'none';
    if (todo.length && !noBundles.current) {
      way = bundlingOf(await getCapabilities(config, { account: leader, chainId: chain.id }).catch(() => undefined));
      setBundling(way);
    }
    if (way === 'atomic') {
      // One transaction per bundle: the start goes with the last listing when the seed is there and it fits.
      setAt({ step: 'start' });
      setWaits('deposit');
      const ready = (await seedLanded()) === null;
      const calls = [
        ...todo.map((batch) => ({
          limit: listingLimit(batch.markets),
          call: { at: { step: 'markets', batch: batch.index } as DraftAt, call: encoded(batch.markets) },
        })),
        ...(ready ? [{ limit: startLimit, call: { at: { step: 'start' } as DraftAt, call: encoded(null) } }] : []),
      ];
      const outcome = await sendBundles(
        packCalls(calls).map((bundle) => ({ at: bundle[0].at, calls: bundle.map((c) => c.call), atomic: true })),
      );
      if (outcome === 'halted') return;
    } else if (way === 'calls' && todo.length > 1) {
      // Every listing after one confirmation, each its own transaction; the start follows once they are all in.
      const outcome = await sendBundles([
        {
          at: { step: 'markets', batch: todo[0].index },
          calls: todo.map((batch) => encoded(batch.markets)),
          atomic: false,
        },
      ]);
      if (outcome === 'halted') return;
    }

    // One transaction per step for whatever is left: all of it without bundles, a bundle's failed part with them.
    chainNow = await readChain();
    if (!chainNow.isDraft) return finish();
    for (const batch of skip ? [] : batchesLeft(planned(), chainNow.listed)) {
      const where: DraftAt = { step: 'markets', batch: batch.index };
      // Checked again: a bundle's call may have failed on a market the platform delisted meanwhile.
      const refused = await refusal(batch.markets, where);
      if (refused) return setHalt(refused);
      if (!(await send(where, () => writeContract(config, { ...listCall(batch.markets), account: leader })))) {
        // A market the platform delisted since the check says so by name.
        const after = await refusal(batch.markets, where);
        if (after?.kind === 'notAllowed') setHalt(after);
        return;
      }
    }

    const start: DraftAt = { step: 'start' };
    setAt(start);
    setWaits('deposit');
    const notYet = await seedLanded();
    if (notYet !== null) return setHalt({ kind: 'failed', at: start, reason: notYet });
    if (!(await send(start, () => writeContract(config, { ...startCall(), account: leader })))) return;
    chainNow = await readChain();
    if (!chainNow.isDraft) await finish();
  };

  const go = async (skip: boolean) => {
    if (!vault || !leader || busy.current) return;
    busy.current = true;
    setHalt(null);
    try {
      await steps(skip);
    } catch (cause) {
      // A chain read that did not answer: nothing was asked of the wallet for it.
      setHalt({ kind: 'failed', at: { step: 'start' }, reason: reason(cause) });
    } finally {
      busy.current = false;
      setWaits(null);
      void lists.refetch();
    }
  };

  const total = chosen?.length ?? null;
  const listedCount = chosen ? chosen.filter((asset) => listed.has(asset)).length : listed.size;
  return {
    /** `draft()` reads true. */
    isDraft: draft.draft,
    loading: draft.loading || (draft.draft && lists.isPending),
    /** The chosen list is kept in this browser: what is still to list is known. */
    known: stored !== null,
    /** The plan's batches and which are listed by now (the chain's list). */
    batches,
    batchDone: batches.map((batch) => batch.every((asset) => listed.has(asset))),
    listed,
    listedCount,
    /** The chosen list's length; null when this browser does not know it. */
    total,
    /** Batches still to send. */
    left: left.length,
    /** Transactions left: the batches and the start. */
    stepsLeft: draft.draft ? left.length + 1 : 0,
    at,
    waits,
    halt,
    bundling,
    busy: waits !== null,
    /** Every step that is left, the start included. */
    run: () => go(false),
    /** The start, without the batches that are left: the list is fixed as it is. */
    startNow: () => go(true),
    /** The platform no longer allows `asset`: off the list, then on with the rest. */
    removeAndRun: (asset: number) => {
      if (leader && vault) dropMarket(leader, vault, asset);
      reload();
      return go(false);
    },
    dismiss: () => setHalt(null),
  };
}

export type DraftSetup = ReturnType<typeof useDraftSetup>;
