'use client';

import { createContext, useCallback, useContext } from 'react';

/**
 * Resolves true once the connected wallet has a valid signed acceptance of the current Terms (asking for one first if
 * needed), false if the user closed the dialog or refused the signature. With no wallet connected it resolves true:
 * there is nothing to sign with, and the action fails on its own.
 */
export type EnsureAccepted = () => Promise<boolean>;

/** Thrown by `requireAccepted` when the user declined: catch sites stay quiet for it (no error message). */
export class TermsDeclinedError extends Error {
  constructor() {
    super('Terms not accepted');
    this.name = 'TermsDeclinedError';
  }
}

export const isTermsDeclined = (cause: unknown): cause is TermsDeclinedError => cause instanceof TermsDeclinedError;

/** Without the provider every action is refused, so a missing provider shows at once instead of skipping the gate. */
export const TermsAcceptanceContext = createContext<EnsureAccepted>(async () => false);

/**
 * The gate in front of every write. `ensureAccepted` for code that returns null on failure (useTx.run);
 * `requireAccepted` for code that throws on failure, with TermsDeclinedError, which catch sites ignore.
 */
export function useTermsAcceptance() {
  const ensureAccepted = useContext(TermsAcceptanceContext);
  const requireAccepted = useCallback(async () => {
    if (!(await ensureAccepted())) throw new TermsDeclinedError();
  }, [ensureAccepted]);
  return { ensureAccepted, requireAccepted };
}
