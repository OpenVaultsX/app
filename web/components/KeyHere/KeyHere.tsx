'use client';

import React, { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { zeroAddress, type Address } from 'viem';

import { useVaultActions } from '@/lib/hooks/useVaultActions';
import {
  claimAgentKey,
  createAgentKey,
  dropMadeKey,
  keepMadeKey,
  parseAgentKey,
  saveAgentKey,
} from '@/lib/hyperliquid/agentKey';
import Button from '@/ui/Button/Button';

import styles from './KeyHere.module.scss';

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
  const actions = useVaultActions(vault);
  const [pasting, setPasting] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const hasKey = agent.toLowerCase() !== zeroAddress;
  // Whatever was typed goes with the field: nothing of the key stays in state once the leader moves on.
  useEffect(() => () => setText(''), []);
  // The key may be here after all: made for a transaction that was mined with its page gone.
  useEffect(() => {
    if (claimAgentKey(vault, agent)) onReady?.();
  }, [vault, agent]);

  const applyPasted = () => {
    const key = parseAgentKey(text);
    if (!key) return setError(t('notAKey'));
    if (key.address.toLowerCase() !== agent.toLowerCase()) return setError(t('notThisVault'));
    saveAgentKey(vault, key);
    setText('');
    setPasting(false);
    setError(null);
    onReady?.();
  };

  const newKey = async () => {
    const key = createAgentKey();
    keepMadeKey(key);
    if (await actions.setAgent(key.address)) {
      claimAgentKey(vault, key.address);
      // One made for the agent this replaces, if the registering page never saw it mined, is of no use now.
      if (hasKey) dropMadeKey(agent);
      onReady?.();
    }
  };

  return (
    <div className={styles.box}>
      <p className={styles.text}>{hasKey ? t('elsewhere') : t('none')}</p>
      {pasting ? (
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
            value={text}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => setText('')}
            onKeyDown={(e) => e.key === 'Enter' && text.trim() && applyPasted()}
          />
          <Button
            size="small"
            theme="secondary"
            disabled={!text.trim()}
            // Keeps the focus (and so the text) in the field while the click lands; blur clears it otherwise.
            onMouseDown={(e) => e.preventDefault()}
            onClick={applyPasted}
          >
            {t('use')}
          </Button>
        </div>
      ) : (
        <div className={styles.row}>
          {hasKey ? (
            <Button
              size="small"
              theme="secondary"
              onClick={() => setPasting(true)}
            >
              {t('paste')}
            </Button>
          ) : null}
          <Button
            size="small"
            theme={hasKey ? 'secondary' : undefined}
            loading={actions.pending}
            onClick={() => void newKey()}
          >
            {hasKey ? t('newHere') : t('create')}
          </Button>
        </div>
      )}
      {pasting ? <p className={styles.text}>{t('pasteNote')}</p> : null}
      {error ? <p className={styles.error}>{error}</p> : null}
      {actions.error ? <p className={styles.error}>{actions.error}</p> : null}
    </div>
  );
};

export default KeyHere;
