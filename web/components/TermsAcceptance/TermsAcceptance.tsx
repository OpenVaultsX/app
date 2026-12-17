'use client';

import React, { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import { BaseError, verifyMessage, type Address } from 'viem';
import { useConfig } from 'wagmi';
import { getAccount, getPublicClient, signMessage } from 'wagmi/actions';

import IssuesText from '@/components/IssuesText/IssuesText';
import { Link } from '@/i18n/routing';
import { chain } from '@/lib/config/network';
import { TERMS_VERSION } from '@/lib/config/terms';
import { TermsAcceptanceContext } from '@/lib/hooks/useTermsAcceptance';
import {
  hasValidAcceptance,
  saveAcceptance,
  termsMessage,
  termsStorageKey,
  type Verifier,
} from '@/lib/terms/acceptance';
import confirmStyles from '@/ui/Confirm/Confirm.module.scss';

import styles from './TermsAcceptance.module.scss';

/** The user turned the signature down in the wallet (EIP-1193 4001), as opposed to the wallet failing. */
const isRefusal = (cause: unknown) =>
  (cause instanceof BaseError && Boolean(cause.walk((e) => (e as { code?: number }).code === 4001))) ||
  /reject|denied|cancel/i.test(String((cause as Error)?.message ?? cause));

type Request = { address: Address; resolve: (accepted: boolean) => void; promise: Promise<boolean> };

/**
 * Before the first write from a wallet, asks it to sign the Terms of Use and Risk disclosure (a message, no gas) and
 * keeps the signature in this browser. Browsing needs nothing. There is no server: the record lives in localStorage
 * and is checked against the wallet's address each time it is read.
 */
const TermsAcceptanceProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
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
      if (isRefusal(cause)) return finish(false);
      setSigning(false);
      setError(cause instanceof BaseError ? cause.shortMessage : t('dialog.failed'));
    }
  };

  return (
    <TermsAcceptanceContext.Provider value={ensureAccepted}>
      {children}
      <dialog
        ref={dialog}
        className={clsx(confirmStyles.dialog, styles.dialog)}
        aria-labelledby="terms-dialog-title"
        // Esc closes the dialog: the action does not go ahead.
        onClose={() => pending.current && finish(false)}
      >
        {request ? (
          <div className={confirmStyles.panel}>
            <h3 id="terms-dialog-title">{t('dialog.title')}</h3>
            <ul>
              {(t.raw('dialog.summary') as string[]).map((line) => (
                <li key={line}>
                  <IssuesText text={line} />
                </li>
              ))}
            </ul>
            <p className={styles.links}>
              <Link
                href="/terms"
                target="_blank"
                rel="noopener"
              >
                {t('dialog.terms')}
              </Link>
              <Link
                href="/risks"
                target="_blank"
                rel="noopener"
              >
                {t('dialog.risks')}
              </Link>
            </p>
            <label className={styles.check}>
              <input
                type="checkbox"
                checked={checked}
                onChange={(event) => setChecked(event.target.checked)}
              />
              <span>{t('dialog.restricted')}</span>
            </label>
            <p className={styles.note}>{t('dialog.note')}</p>
            {error ? (
              <p
                className={styles.error}
                role="alert"
              >
                {error}
              </p>
            ) : null}
            <div className={confirmStyles.buttons}>
              <button
                type="button"
                className={confirmStyles.cancel}
                onClick={() => finish(false)}
              >
                {t('dialog.cancel')}
              </button>
              <button
                type="button"
                className={confirmStyles.confirm}
                disabled={!checked || signing}
                aria-busy={signing}
                onClick={() => void sign()}
              >
                {signing ? t('dialog.signing') : t('dialog.sign')}
              </button>
            </div>
          </div>
        ) : null}
      </dialog>
    </TermsAcceptanceContext.Provider>
  );
};

export default TermsAcceptanceProvider;
