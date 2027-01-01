'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { type Address } from 'viem';

import Button from '@/ui/Button/Button';

import styles from './KeyHere.module.scss';
import { useKeyHere } from './useKeyHere';

type Props = {
  vault: Address;
  /** The API key the vault has registered now (zero: none). */
  agent: Address;
  /** Called once this browser holds the vault's key. */
  onReady?: () => void;
};

/**
 * For the leader of an API vault whose key is not in this browser: finish right here, without going anywhere.
 * Paste the vault's key (from the browser or bot that has it; checked against the registered address), or register a
 * new key made in this browser (one transaction; the old key stops working).
 *
 * The paste field is a text input masked by CSS, not type="password": browsers offer to save password fields in
 * their (synced) password manager, and the key must not land there (AGENT_KEY_REVIEW F4). The text is cleared when
 * the field loses focus and when the component unmounts.
 */
const KeyHere: React.FC<Props> = ({ vault, agent, onReady }) => {
  const t = useTranslations('KeyHere');
  const vm = useKeyHere({ vault, agent, onReady });

  return (
    <div className={styles.box}>
      <p className={styles.text}>{vm.hasKey ? t('elsewhere') : t('none')}</p>
      {vm.pasting ? (
        <div className={styles.row}>
          <input
            type="text"
            inputMode="text"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            data-1p-ignore
            data-lpignore="true"
            data-bwignore
            data-form-type="other"
            className={styles.input}
            aria-label={t('label')}
            placeholder={t('placeholder')}
            value={vm.text}
            onChange={(e) => vm.setText(e.target.value)}
            onBlur={vm.clearText}
            onKeyDown={(e) => e.key === 'Enter' && vm.canApply && vm.applyPasted()}
          />
          <Button
            size="small"
            theme="secondary"
            disabled={!vm.canApply}
            // Keeps the focus (and so the text) in the field while the click lands; blur clears it otherwise.
            onMouseDown={(e) => e.preventDefault()}
            onClick={vm.applyPasted}
          >
            {t('use')}
          </Button>
        </div>
      ) : (
        <div className={styles.row}>
          {vm.hasKey ? (
            <Button
              size="small"
              theme="secondary"
              onClick={vm.startPasting}
            >
              {t('paste')}
            </Button>
          ) : null}
          <Button
            size="small"
            theme={vm.hasKey ? 'secondary' : undefined}
            loading={vm.pending}
            onClick={vm.newKey}
          >
            {vm.hasKey ? t('newHere') : t('create')}
          </Button>
        </div>
      )}
      {vm.pasting ? <p className={styles.text}>{t('pasteNote')}</p> : null}
      {vm.error ? <p className={styles.error}>{vm.error}</p> : null}
      {vm.actionError ? <p className={styles.error}>{vm.actionError}</p> : null}
    </div>
  );
};

export default KeyHere;
