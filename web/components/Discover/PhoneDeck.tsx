'use client';

import React, { useState } from 'react';
import { useTranslations } from 'next-intl';
import { useAccount } from 'wagmi';

import { vaultHref } from '@/components/AppShell/appPaths';
import { studioHref } from '@/components/Studio/tabs';
import InkDot from '@/components/VaultArt/InkDot';
import { Link, useRouter } from '@/i18n/routing';
import { useSavedVaults } from '@/lib/hooks/useStored';
import { useVaultStats } from '@/lib/hooks/useVaultStats';
import { formatSignedFraction } from '@/lib/utils/format';
import {
  commit,
  COMPARE_MAX,
  deckCards,
  EMPTY_DECK,
  toFront,
  toggleCompare,
  undo,
  type DeckMove,
  type DeckState,
} from '@/lib/vaults/deck';
import { hasPeriod, isLedBy, periodReturn, pickVaults, type Period } from '@/lib/vaults/discover';
import type { VaultStats } from '@/lib/vaults/stats';
import Button, { buttonClass } from '@/ui/Button/Button';

import Deck from './Deck';
import Sheet from './Sheet';
import styles from './Discover.module.scss';

type Props = { list: VaultStats[]; period: Period; empty: React.ReactNode; filters: React.ReactNode };

/**
 * Discover on a phone: the swipe deck over the filtered list, with the filters and the saved vaults in bottom sheets.
 * Saved vaults can be picked (up to three) for the compare view. Skips last for the visit; saves are kept.
 */
const PhoneDeck: React.FC<Props> = ({ list, period, empty, filters }) => {
  const t = useTranslations('Discover');
  const router = useRouter();
  const { address } = useAccount();
  const { stats } = useVaultStats();
  const [saved, setSaved] = useSavedVaults();
  const [state, setState] = useState<DeckState>(EMPTY_DECK);
  const [front, setFront] = useState<string | null>(null);
  const [sheet, setSheet] = useState<'filters' | 'saved' | null>(null);
  const [picks, setPicks] = useState<string[]>([]);
  const [refused, setRefused] = useState(false);
  const cards = toFront(deckCards(list, state, saved), front);
  const savedRows = pickVaults(stats, saved);

  const move = (vault: VaultStats, kind: DeckMove) => {
    const key = vault.address.toLowerCase();
    setFront(null);
    if (kind === 'save' && !saved.includes(key)) setSaved([...saved, key]);
    setState((s) => commit(s, key, kind));
    // "Back it" opens the ticket only for a vault that takes deposits; otherwise the page, which says why not.
    if (kind === 'back')
      router.push(
        isLedBy(vault, address)
          ? studioHref(vault.address)
          : vault.depositState === 'open'
            ? `${vaultHref(vault)}#deposit`
            : vaultHref(vault),
      );
  };
  const back = () => {
    const { state: next, undone } = undo(state);
    if (!undone) return;
    if (undone.move === 'save') setSaved(saved.filter((a) => a !== undone.address));
    setState(next);
    setFront(undone.address);
  };
  const pick = (vault: VaultStats) => {
    const next = toggleCompare(picks, vault.address);
    setPicks(next.picks);
    setRefused(next.refused);
  };

  return (
    <>
      <div className={styles.deckTop}>
        <Button
          theme="secondary"
          size="small"
          onClick={() => setSheet('filters')}
        >
          {t('deck.filters')}
        </Button>
        <Button
          theme="secondary"
          size="small"
          onClick={() => setSheet('saved')}
        >
          {t('deck.saved', { count: savedRows.length })}
        </Button>
        <span className={styles.spacer} />
        <span className={styles.note}>{t('filters.count', { count: list.length })}</span>
      </div>
      <Deck
        cards={cards}
        period={period}
        isOwn={(v) => isLedBy(v, address)}
        onMove={move}
        onUndo={state.history.length ? back : undefined}
        empty={
          <>
            <h3>{t('deck.emptyTitle')}</h3>
            <p>{state.history.length || saved.length ? t('deck.emptySeen') : t('deck.emptyNone')}</p>
            <div className={styles.deckTop}>
              {state.skipped.length ? (
                <Button
                  theme="secondary"
                  size="small"
                  onClick={() => setState({ ...state, skipped: [] })}
                >
                  {t('deck.again')}
                </Button>
              ) : null}
              {savedRows.length >= 2 ? (
                <Button
                  size="small"
                  onClick={() => setSheet('saved')}
                >
                  {t('deck.compare')}
                </Button>
              ) : null}
            </div>
            {state.history.length ? null : empty}
          </>
        }
      />
      <Sheet
        open={sheet === 'filters'}
        title={t('deck.filters')}
        onClose={() => setSheet(null)}
      >
        {filters}
      </Sheet>
      <Sheet
        open={sheet === 'saved'}
        title={t('deck.savedTitle')}
        onClose={() => setSheet(null)}
      >
        {savedRows.length ? (
          <>
            <p className={styles.note}>{t('deck.pickNote', { max: COMPARE_MAX })}</p>
            <ul className={styles.slist}>
              {savedRows.map((v) => {
                const on = picks.includes(v.address.toLowerCase());
                return (
                  <li key={v.address}>
                    <input
                      type="checkbox"
                      checked={on}
                      aria-label={t('deck.pick', { name: v.name })}
                      onChange={() => pick(v)}
                    />
                    <InkDot
                      seed={v.address}
                      monthReturn={v.month}
                    />
                    <Link href={vaultHref(v)}>{v.name}</Link>
                    <span className={styles.num}>
                      {v.stopped
                        ? t('card.final')
                        : periodReturn(v, period) === null
                          ? '—'
                          : hasPeriod(v, period)
                            ? formatSignedFraction(periodReturn(v, period), 1)
                            : t('card.new')}
                    </span>
                    <button
                      type="button"
                      className={styles.sheetClose}
                      onClick={() => setSaved(saved.filter((a) => a !== v.address.toLowerCase()))}
                    >
                      {t('deck.remove')}
                    </button>
                  </li>
                );
              })}
            </ul>
            {refused ? <p className={styles.note}>{t('deck.pickMax', { max: COMPARE_MAX })}</p> : null}
            {picks.length >= 2 ? (
              <Link
                href={`/compare?v=${picks.join(',')}`}
                className={buttonClass({ size: 'small' })}
              >
                {t('deck.compareN', { count: picks.length })}
              </Link>
            ) : (
              <p className={styles.note}>{t('deck.pickTwo')}</p>
            )}
          </>
        ) : (
          <p className={styles.note}>{t('deck.noneSaved')}</p>
        )}
      </Sheet>
    </>
  );
};

export default PhoneDeck;
