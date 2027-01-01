'use client';

import { useEffect, useRef, useState } from 'react';
import type { Address } from 'viem';

import { useSyncReport } from '@/components/SyncStatus/useSyncStatus';
import { explorerUrl } from '@/lib/config/network';
import { useOutsideFunds } from '@/lib/hooks/useOutsideFunds';
import { useVaultContract } from '@/lib/hooks/useVaultContract';
import { useOurVaultDetail } from '@/lib/data';
import { useVaultHistory } from '@/lib/hooks/useVaultHistory';
import { useVaultDraft } from '@/lib/hooks/useVaultDraft';
import { useVaultReadiness } from '@/lib/hooks/useVaultReadiness';
import { useRoleSettled } from '@/lib/hooks/useRoleSettled';
import { useVaultStats } from '@/lib/data';
import { useOurVaultSync } from '@/lib/hooks/useVaultSync';
import { TradingMode } from '@/lib/types/vault';
import { sameAddress } from '@/lib/utils/address';
import { sharesToNumber, usdcToNumber } from '@/lib/utils/format';
import { kindOfMode } from '@/lib/vaults/kinds';
import { gapOf } from '@/lib/vaults/stats';

import type { FactsheetTab } from './FactsheetTabs';
import { sharePriceFigure } from './sharePrice';

/** A vault's factsheet: its reads, figures, tabs, the leader's role and the ticket's deep link. */
export function useFactsheet(vault: Address) {
  const { details, user, isLoading, error, sync } = useVaultContract(vault);
  const history = useVaultHistory(vault);
  const priceNow = details?.sharePrice != null ? sharesToNumber(details.sharePrice) : null;
  const detail = useOurVaultDetail(vault, details ? kindOfMode(details.state.mode) : 'public', priceNow);
  const { byAddress, stats, sync: listSync } = useVaultStats();
  const stat = byAddress(vault);
  // The shell's sync bar: the vault's reads and the list's (the key figures come from it), the vault's account and
  // its portfolio on Hyperliquid.
  useSyncReport(useOurVaultSync(vault, sync, listSync, { kind: details ? kindOfMode(details.state.mode) : undefined }));
  const [tab, setTab] = useState<FactsheetTab>('positions');
  const [copied, setCopied] = useState(false);
  const tabsRef = useRef<HTMLElement>(null);
  const readiness = useVaultReadiness(vault, details ?? null);
  // A public vault its leader has not started: no deposit, no order, not in the lists.
  const { draft } = useVaultDraft(details?.state.mode === TradingMode.Strict ? vault : undefined);
  const roleSettled = useRoleSettled();
  const outside = useOutsideFunds(vault, details ?? null);

  // From a Deposit link (#deposit, #withdraw): the ticket exists once the vault has loaded; go there then.
  const jumped = useRef(false);
  const loaded = Boolean(details);
  useEffect(() => {
    if (!loaded || jumped.current) return;
    const hash = window.location.hash;
    if (hash !== '#deposit' && hash !== '#withdraw') return;
    jumped.current = true;
    document.getElementById('deposit')?.scrollIntoView({ block: 'start' });
    document
      .getElementById(hash === '#withdraw' ? 'withdraw-amount' : 'deposit-amount')
      ?.focus({ preventScroll: true });
  }, [loaded]);

  if (isLoading) return { state: 'loading' as const };
  if (error || !details) return { state: 'missing' as const };

  // The result since launch and the drawdown mix the two sources: the ranked time-weighted figure from the account's
  // portfolio on Hyperliquid, read beside the contract's statistics. Until both answered they stay "—" (the figure
  // would otherwise show one value and then another); once they have, a record without portfolio samples (a vault
  // minutes old) falls back to the share price's own change from $1.0000.
  const mixedPending = !stat || gapOf(stat, 'sinceLaunch') === 'loading';

  return {
    state: 'ready' as const,
    vault,
    details,
    user,
    history: history.data,
    stat,
    stats,
    // Who is looking is known once the wallet has reconnected (useRoleSettled); until then the role-dependent parts
    // (the leader's strip and setup block, a visitor's save and share buttons) hold their place and show nothing.
    roleSettled,
    isLeader: roleSettled && sameAddress(user, details.state.leader),
    strict: details.state.mode === TradingMode.Strict,
    isPublic: kindOfMode(details.state.mode) === 'public',
    draft,
    readiness,
    outside,
    series: detail.series,
    failedSamples: detail.series.priceSamples?.failed ?? 0,
    explorer: explorerUrl('address', vault),
    tvl: stat?.tvl ?? usdcToNumber(details.netAssets ?? 0n),
    inProfit: stat?.inProfit ?? null,
    sinceLaunch: mixedPending ? null : (stat.sinceLaunch ?? (priceNow !== null ? priceNow - 1 : null)),
    drawdown: mixedPending ? null : stat.maxDrawdown,
    // The share price a depositor buys at, and its change over the chart's 24-hour share-price line.
    sharePrice: sharePriceFigure(priceNow, detail.series.byPeriod.day.price),
    tab,
    setTab,
    tabsRef,
    copied,
    openTab: (next: FactsheetTab) => {
      setTab(next);
      tabsRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    },
    share: () => {
      void navigator.clipboard?.writeText(window.location.href).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      });
    },
  };
}

export type FactsheetModel = Extract<ReturnType<typeof useFactsheet>, { state: 'ready' }>;
