'use client';

import { useEffect, useRef, useState } from 'react';

import { vaultHref } from '@/components/AppShell/appPaths';
import { useRouter } from '@/i18n/routing';
import type { TradeRow } from '@/lib/data';
import { useNarrow } from '@/lib/hooks/useNarrow';
import { useNow } from '@/lib/hooks/useNow';
import type { VaultStats } from '@/lib/vaults/stats';

/** Unix seconds on the chain's clock, ticking every 10 s: the relative times re-render together (lib/hooks/useNow). */
export function useTradesClock(): number {
  return useNow(10_000);
}

/** Ids seen in an earlier render: a row not among them is new and gets the tint. */
export function useFresh(rows: TradeRow[] | null): Set<string> {
  const seen = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    if (!rows) return;
    const ids = new Set(rows.map((r) => r.id));
    if (seen.current) {
      const added = new Set([...ids].filter((id) => !seen.current!.has(id)));
      seen.current = ids;
      if (!added.size) return;
      setFresh(added);
      const t = setTimeout(() => setFresh(new Set()), 1200);
      return () => clearTimeout(t);
    }
    seen.current = ids;
  }, [rows]);
  return fresh;
}

/** The trades table's state: the layout (two lines per row on phones), the rows just in, and each row's vault. */
export function useTradesTable(rows: TradeRow[] | null, stats: Map<string, VaultStats> | undefined) {
  const router = useRouter();
  const narrow = useNarrow();
  const fresh = useFresh(rows);
  const vaultOf = (r: TradeRow) => stats?.get(r.vault.toLowerCase());
  const hrefOf = (r: TradeRow) => vaultHref({ address: r.vault, mode: r.vaultKind });
  return {
    narrow,
    isFresh: (r: TradeRow) => fresh.has(r.id),
    vaultOf,
    hrefOf,
    nameOf: (r: TradeRow) => vaultOf(r)?.name ?? r.vaultName ?? r.vault,
    openVault: (r: TradeRow) => router.push(hrefOf(r)),
  };
}
