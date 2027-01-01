'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';
import { useConfig, useReadContract } from 'wagmi';

import { chain } from '@/lib/config/network';
import { OpenVault } from '@/lib/contracts';
import { batchesLeft } from '@/lib/create/draftPlan';
import { draftFlow, type DraftFlow, type DraftText } from '@/lib/create/draftFlow';
import { dropDraft, dropMarket, loadDraft, type StoredDraft } from '@/lib/create/draftStore';
import { useTermsAcceptance } from '@/lib/hooks/useTermsAcceptance';
import { useTx } from '@/lib/hooks/useTx';
import { useVaultDraft } from '@/lib/hooks/useVaultDraft';

/**
 * A public vault's draft, for its leader: what is listed (OpenVault.lists, read from the chain), what this browser
 * knows is still to list (lib/create/draftStore), and the steps that are left, which lib/create/draftFlow sends: every
 * `listMarkets` batch left, then `start`. This hook holds the flow and renders its state.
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

  const text: DraftText = {
    switched: (address) => t('switched', { address }),
    revert: (name) => (tt.has(`errors.${name}`) ? tt(`errors.${name}`) : tt('errors.generic', { name })),
    failed: () => tt('failed'),
  };
  /** The draft is started: the kept list goes and everything is read again. */
  const finished = async () => {
    if (leader && vault) dropDraft(leader, vault);
    await Promise.all([draft.refetch(), lists.refetch(), queryClient.invalidateQueries()]);
    reload();
    onStarted?.();
  };
  // What the flow reads at the moment it needs it: always this render's.
  const now = useRef({ vault, leader, tx, text, ensureAccepted, finished, refetchLists: lists.refetch });
  now.current = { vault, leader, tx, text, ensureAccepted, finished, refetchLists: lists.refetch };

  const [flow] = useState<DraftFlow>(() =>
    draftFlow({
      config,
      vault: () => now.current.vault,
      leader: () => now.current.leader,
      planned: () => {
        const { vault, leader } = now.current;
        return vault && leader ? (loadDraft(leader, vault)?.batches ?? []) : [];
      },
      get tx() {
        return now.current.tx;
      },
      get text() {
        return now.current.text;
      },
      ensureAccepted: () => now.current.ensureAccepted(),
      invalidate: () => queryClient.invalidateQueries(),
      finished: () => now.current.finished(),
      refresh: () => void now.current.refetchLists(),
    }),
  );
  useEffect(() => {
    flow.attach();
    return () => flow.detach();
  }, [flow]);
  const { at, waits, halt, bundling } = useSyncExternalStore(flow.subscribe, flow.state, flow.state);

  const batches = stored?.batches ?? [];
  const left = batchesLeft(batches, listed);
  const chosen = stored?.markets ?? null;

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
    run: flow.run,
    /** The start, without the batches that are left: the list is fixed as it is. */
    startNow: flow.startNow,
    /** The platform no longer allows `asset`: off the list, then on with the rest. */
    removeAndRun: (asset: number) => {
      if (leader && vault) dropMarket(leader, vault, asset);
      reload();
      return flow.run();
    },
    dismiss: flow.dismiss,
  };
}

export type DraftSetup = ReturnType<typeof useDraftSetup>;
