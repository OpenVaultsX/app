'use client';

import { useSyncExternalStore } from 'react';

/** One transaction the site is walking the user through, shown in the corner until done. */
export type TxToast = {
  id: number;
  title: string;
  note?: string;
  /** Position in a multi-transaction flow (approve → deposit, request → payout). */
  step?: number;
  of?: number;
  phase: 'wallet' | 'pending' | 'done' | 'error';
  error?: string;
};

let toasts: TxToast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

/** A flow of several transactions: each `run` inside it takes the next step number. */
let flow: { of: number; step: number } | null = null;

export const txFlow = {
  start(of: number) {
    flow = of > 1 ? { of, step: 0 } : null;
  },
  next(): { step?: number; of?: number } {
    if (!flow) return {};
    flow.step += 1;
    const position = { step: flow.step, of: flow.of };
    if (flow.step >= flow.of) flow = null;
    return position;
  },
  cancel() {
    flow = null;
  },
};

export const txToasts = {
  open(toast: Omit<TxToast, 'id' | 'phase'>): number {
    const id = nextId++;
    toasts = [...toasts.slice(-2), { ...toast, id, phase: 'wallet' }];
    emit();
    return id;
  },
  update(id: number, patch: Partial<TxToast>) {
    toasts = toasts.map((toast) => (toast.id === id ? { ...toast, ...patch } : toast));
    emit();
    if (patch.phase === 'done') setTimeout(() => txToasts.dismiss(id), 4_000);
  },
  dismiss(id: number) {
    toasts = toasts.filter((toast) => toast.id !== id);
    emit();
  },
};

export function useTxToasts(): TxToast[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => toasts,
    () => toasts,
  );
}
