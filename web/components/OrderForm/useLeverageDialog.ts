'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';

import { isTermsDeclined } from '@/lib/hooks/useTermsAcceptance';

type Args = { coin: string; current: number; max: number; onConfirm: (leverage: number) => Promise<void> };

/** The leverage dialog's state: the value picked (1 to the market's maximum) and the change Confirm sends. */
export function useLeverageDialog({ coin, current, max, onConfirm }: Args) {
  const t = useTranslations('Leverage');
  const dialog = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState(current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setValue(current), [current, coin]);

  const open = () => {
    setValue(current);
    setError(null);
    dialog.current?.showModal();
  };
  const clamp = (next: number) => Math.min(max, Math.max(1, Math.round(next) || 1));
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm(value);
      dialog.current?.close();
    } catch (cause) {
      if (isTermsDeclined(cause)) return dialog.current?.close();
      setError(cause instanceof Error ? cause.message : t('failed'));
    } finally {
      setBusy(false);
    }
  };
  const fill = max > 1 ? ((value - 1) / (max - 1)) * 100 : 100;

  return {
    dialog,
    value,
    busy,
    error,
    fill,
    canConfirm: !busy && value !== current,
    pick: (next: number) => setValue(clamp(next)),
    open,
    close: () => dialog.current?.close(),
    // A click on the backdrop (the dialog itself, outside its panel) closes it.
    backdropClick: (target: EventTarget) => {
      if (target === dialog.current) dialog.current?.close();
    },
    confirm: () => void confirm(),
  };
}
