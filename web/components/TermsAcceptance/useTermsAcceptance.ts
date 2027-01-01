'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { BaseError, verifyMessage, type Address } from 'viem';
import { useConfig } from 'wagmi';
import { getAccount, getPublicClient, signMessage } from 'wagmi/actions';

import { chain } from '@/lib/config/network';
import { TERMS_VERSION } from '@/lib/config/terms';
import { isUserRejection } from '@/lib/contracts/rejection';
import {
  hasValidAcceptance,
  saveAcceptance,
  termsMessage,
  termsStorageKey,
  type Verifier,
} from '@/lib/terms/acceptance';

type Request = { address: Address; resolve: (accepted: boolean) => void; promise: Promise<boolean> };

/**
 * The Terms gate's state and actions: `ensureAccepted` for the context, and the dialog it opens (the request, the
 * checkbox, the signature). The view only renders what this returns.
 */
export function useTermsAcceptance() {
  const config = useConfig();
  const t = useTranslations('Terms');
  const dialog = useRef<HTMLDialogElement>(null);
  // Acceptances checked in this tab, so each later action does not verify the signature again.
  const verified = useRef(new Set<string>());
  const pending = useRef<Request | null>(null);
  const [request, setRequest] = useState<Request | null>(null);
  const [checked, setChecked] = useState(false);
  const [signing, setSigning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** EOA signatures locally; a contract wallet's (ERC-1271) through the chain. */
  const verify: Verifier = useCallback(
    async (args) => {
      if (await verifyMessage(args).catch(() => false)) return true;
      const client = getPublicClient(config, { chainId: chain.id });
      return client ? client.verifyMessage(args).catch(() => false) : false;
    },
    [config],
  );

  const finish = useCallback((accepted: boolean) => {
    const current = pending.current;
    pending.current = null;
    setRequest(null);
    setSigning(false);
    dialog.current?.close();
    current?.resolve(accepted);
  }, []);

  const ensureAccepted = useCallback(async () => {
    const { address } = getAccount(config);
    if (!address) return true;
    const key = termsStorageKey(TERMS_VERSION, address);
    if (verified.current.has(key)) return true;
    if (await hasValidAcceptance(address, TERMS_VERSION, verify)) {
      verified.current.add(key);
      return true;
    }
    // Two actions at once (or a double click) share one dialog.
    if (pending.current?.address === address) return pending.current.promise;
    pending.current?.resolve(false);
    let resolve: (accepted: boolean) => void = () => undefined;
    const promise = new Promise<boolean>((done) => (resolve = done));
    const next = { address, resolve, promise };
    pending.current = next;
    setChecked(false);
    setError(null);
    setRequest(next);
    return promise;
  }, [config, verify]);

  useEffect(() => {
    if (request && !dialog.current?.open) dialog.current?.showModal();
  }, [request]);

  const sign = async () => {
    if (!request) return;
    const { address } = request;
    setSigning(true);
    setError(null);
    try {
      const message = termsMessage(address, TERMS_VERSION);
      const signature = await signMessage(config, { account: address, message });
      // Kept for this tab even when the browser refuses storage (private mode): the user signed.
      saveAcceptance({ address, version: TERMS_VERSION, message, signature, signedAt: new Date().toISOString() });
      verified.current.add(termsStorageKey(TERMS_VERSION, address));
      finish(true);
    } catch (cause) {
      if (isUserRejection(cause)) return finish(false);
      setSigning(false);
      setError(cause instanceof BaseError ? cause.shortMessage : t('dialog.failed'));
    }
  };

  return {
    dialog,
    open: request !== null,
    checked,
    signing,
    error,
    canSign: checked && !signing,
    ensureAccepted,
    setChecked,
    sign: () => void sign(),
    cancel: () => finish(false),
    // Esc closes the dialog: the action does not go ahead.
    closed: () => {
      if (pending.current) finish(false);
    },
  };
}
