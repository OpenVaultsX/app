'use client';

import { useEffect, useRef } from 'react';

import { txToasts, useTxToasts as useTxToastList } from '@/lib/txStatus';

/** The transactions in progress, and the popover that keeps their stack above open dialogs. */
export function useTxToasts() {
  const toasts = useTxToastList();
  const root = useRef<HTMLDivElement>(null);

  // A popover sits in the browser's top layer, so the status shows above open dialogs (settings, confirmations);
  // showing it again on each change puts it above whatever opened last.
  useEffect(() => {
    const node = root.current as (HTMLDivElement & { showPopover?: () => void; hidePopover?: () => void }) | null;
    if (!node?.showPopover) return;
    try {
      if (node.matches(':popover-open')) node.hidePopover?.();
      if (toasts.length) node.showPopover();
    } catch {
      // Popover API missing: the stack still shows, under dialogs.
    }
  }, [toasts]);

  return { root, toasts, dismiss: (id: number) => txToasts.dismiss(id) };
}
