'use client';

import React, { useState } from 'react';
import { useTranslations } from 'next-intl';

import { SYMBOL_MAX } from '@/lib/types/vault';

import { clipName, symbolFrom } from '@/lib/create/draft';
import Hero from './Hero';
import { spotId } from '@/lib/create/pointTo';
import type { Part } from './Settings';
import styles from './Hero.module.scss';

const leaveOnEnter = (event: React.KeyboardEvent<HTMLInputElement>) => {
  if (event.key === 'Enter') event.currentTarget.blur();
};

/** The one thing that is up to the leader: the vault's name, typed on its own art. The share symbol follows it until
 *  the leader types another; a name without Latin letters gives none, so then it is asked for. */
const NameHero: React.FC<Part & { seed: string | undefined }> = ({ draft, set, text, seed }) => {
  const t = useTranslations('CreateVault.name');
  const [editing, setEditing] = useState(false);
  const asks = draft.name.trim() !== '' && symbolFrom(draft.name) === '';

  return (
    <Hero
      seed={seed}
      chips={text.chips}
    >
      <input
        id={spotId('name')}
        className={styles.name}
        data-long={draft.name.length > 22 || undefined}
        aria-label={t('label')}
        placeholder={t('placeholder')}
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="done"
        value={draft.name}
        onChange={(event) => {
          const name = clipName(event.target.value);
          set(draft.ownSymbol ? { name } : { name, symbol: symbolFrom(name) });
        }}
        onKeyDown={leaveOnEnter}
      />
      <div className={styles.symbol}>
        {editing || asks ? (
          <label>
            {t('symbol')}
            <input
              id={spotId('symbol')}
              value={draft.symbol}
              maxLength={SYMBOL_MAX}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              enterKeyHint="done"
              // Opened by the leader's click, so the cursor belongs in it.
              autoFocus={editing}
              onChange={(event) =>
                set({ symbol: event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''), ownSymbol: true })
              }
              onKeyDown={leaveOnEnter}
              onBlur={() => {
                setEditing(false);
                // Left empty: back to the one from the name.
                if (!draft.symbol) set({ symbol: symbolFrom(draft.name), ownSymbol: false });
              }}
            />
          </label>
        ) : draft.symbol ? (
          <>
            {t('symbol')} <b>{draft.symbol}</b>
            <button
              type="button"
              onClick={() => setEditing(true)}
            >
              {t('edit')}
            </button>
          </>
        ) : (
          t('fromName')
        )}
      </div>
    </Hero>
  );
};

export default NameHero;
