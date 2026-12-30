import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';

import { chain } from '@/lib/config/network';
import { EMPTY_DRAFT, isDraft, majorMarkets, outOfRange, topMarkets } from '@/lib/create/draft';
import type { Limits } from '@/lib/create/formMath';
import { useHydrated } from '@/lib/hooks/useHydrated';
import type { MarketRowStats } from '@/lib/hooks/useMarketData';
import { createStored } from '@/lib/hooks/useStored';
import { storageKey } from '@/lib/storage/keys';
import type { Market } from '@/lib/types/market';
import { createDraftSchema, type CreateDraft } from '@/lib/types/vault';

/** The draft as this browser keeps it, one per network (market ids and limits differ). Never a key: the one made for
 *  an API vault exists from the creation on, and only its address is ever in the form. */
const useKeptDraft = createStored<CreateDraft | null>(
  storageKey('create-draft', chain.id),
  null,
  (value): value is CreateDraft | null => value === null || isDraft(value),
  // Its name before the namespace.
  [`openvaults:create-draft:${chain.id}`],
);

/**
 * The ready-made market lists. The most traded ones are taken once the day's volumes are in and kept for the visit:
 * what the leader checks on the review is what is sent, however the volumes move meanwhile. Null until then.
 */
function useMarketLists(markets: readonly Market[] | undefined, stats: ReadonlyMap<string, MarketRowStats>) {
  const [top, setTop] = useState<number[] | null>(null);
  useEffect(() => {
    if (!top && markets?.length && stats.size > 0) setTop(topMarkets(markets, stats));
  }, [top, markets, stats]);
  const majors = useMemo(() => majorMarkets(markets ?? []), [markets]);
  return useMemo(() => ({ top, majors }), [top, majors]);
}

export type MarketLists = ReturnType<typeof useMarketLists>;

/** The create form's values: restored from this browser, kept there with every change, and held inside what the
 *  platform allows. */
export function useCreateDraft({
  limit,
  limitsRead,
  markets,
  stats,
}: {
  limit: Limits;
  limitsRead: boolean;
  markets: readonly Market[] | undefined;
  stats: ReadonlyMap<string, MarketRowStats>;
}) {
  const form = useForm<CreateDraft>({ resolver: zodResolver(createDraftSchema), defaultValues: EMPTY_DRAFT });
  const { reset, setValue, getValues, subscribe } = form;
  const draft = form.watch();
  const lists = useMarketLists(markets, stats);
  const hydrated = useHydrated();
  const [kept, keep] = useKeptDraft();

  const set = useCallback(
    (patch: Partial<CreateDraft>) =>
      (Object.keys(patch) as (keyof CreateDraft)[]).forEach((key) => setValue(key, patch[key] as never)),
    [setValue],
  );

  // Kept from its restoring until it has become a vault: the page sets values of its own before that and after it.
  const restored = useRef(false);
  const isOver = useRef(false);
  useEffect(() => {
    if (!hydrated || restored.current) return;
    restored.current = true;
    // A draft kept before a field existed starts that field at its default.
    if (kept) reset({ ...EMPTY_DRAFT, ...kept });
  }, [hydrated, kept, reset]);
  useEffect(
    () =>
      subscribe({
        formState: { values: true },
        callback: ({ values }) => {
          if (restored.current && !isOver.current) keep(values);
        },
      }),
    [subscribe, keep],
  );

  // The platform may have moved its limits since the draft was kept; the leader's minimum share starts at its floor.
  useEffect(() => {
    if (hydrated && limitsRead) set(outOfRange(getValues(), limit));
  }, [hydrated, limitsRead, limit, getValues, set]);

  // The list that is sent follows the choice: a ready-made one as soon as it is known, or the leader's own.
  const { marketList, ownMarkets } = draft;
  useEffect(() => {
    const next = marketList === 'own' ? ownMarkets : lists[marketList];
    if (next && next.join() !== getValues('markets').join()) setValue('markets', next);
  }, [marketList, ownMarkets, lists, getValues, setValue]);

  const forget = useCallback(() => {
    isOver.current = true;
    keep(null);
  }, [keep]);

  return { form, draft, set, lists, forget };
}
