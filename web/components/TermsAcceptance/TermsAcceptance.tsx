'use client';

import React, { type ReactNode } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import IssuesText from '@/components/IssuesText/IssuesText';
import { Link } from '@/i18n/routing';
import { TermsAcceptanceContext } from '@/lib/hooks/useTermsAcceptance';
import confirmStyles from '@/ui/Confirm/Confirm.module.scss';

import styles from './TermsAcceptance.module.scss';
import { useTermsAcceptance } from './useTermsAcceptance';

/**
 * Before the first write from a wallet, asks it to sign the Terms of Use and Risk disclosure (a message, no gas) and
 * keeps the signature in this browser. Browsing needs nothing. There is no server: the record lives in localStorage
 * and is checked against the wallet's address each time it is read.
 */
const TermsAcceptanceProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const t = useTranslations('Terms');
  const vm = useTermsAcceptance();

  return (
    <TermsAcceptanceContext.Provider value={vm.ensureAccepted}>
      {children}
      <dialog
        ref={vm.dialog}
        className={clsx(confirmStyles.dialog, styles.dialog)}
        aria-labelledby="terms-dialog-title"
        // Esc closes the dialog: the action does not go ahead.
        onClose={vm.closed}
      >
        {vm.open ? (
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
                checked={vm.checked}
                onChange={(event) => vm.setChecked(event.target.checked)}
              />
              <span>{t('dialog.restricted')}</span>
            </label>
            <p className={styles.note}>{t('dialog.note')}</p>
            {vm.error ? (
              <p
                className={styles.error}
                role="alert"
              >
                {vm.error}
              </p>
            ) : null}
            <div className={confirmStyles.buttons}>
              <button
                type="button"
                className={confirmStyles.cancel}
                onClick={vm.cancel}
              >
                {t('dialog.cancel')}
              </button>
              <button
                type="button"
                className={confirmStyles.confirm}
                disabled={!vm.canSign}
                aria-busy={vm.signing}
                onClick={vm.sign}
              >
                {vm.signing ? t('dialog.signing') : t('dialog.sign')}
              </button>
            </div>
          </div>
        ) : null}
      </dialog>
    </TermsAcceptanceContext.Provider>
  );
};

export default TermsAcceptanceProvider;
