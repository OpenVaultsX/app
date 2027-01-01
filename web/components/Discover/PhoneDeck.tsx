'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import { vaultHref } from '@/components/AppShell/appPaths';
import InkDot from '@/components/VaultArt/InkDot';
import { Link } from '@/i18n/routing';
import { formatSignedFraction } from '@/lib/utils/format';
import { COMPARE_MAX } from '@/lib/vaults/deck';
import { hasPeriod, periodReturn, type Period } from '@/lib/vaults/discover';
import type { VaultStats } from '@/lib/vaults/stats';
import Button, { buttonClass } from '@/ui/Button/Button';

import Deck from './Deck';
import Sheet from './Sheet';
import styles from './Discover.module.scss';
import { usePhoneDeck } from './usePhoneDeck';

type Props = { list: VaultStats[]; period: Period; empty: React.ReactNode; filters: React.ReactNode };

/**
 * Discover on a phone: the swipe deck over the filtered list, with the filters and the saved vaults in bottom sheets.
 * Saved vaults can be picked (up to three) for the compare view. Skips last for the visit; saves are kept.
 */
const PhoneDeck: React.FC<Props> = ({ list, period, empty, filters }) => {
  const t = useTranslations('Discover');
  const vm = usePhoneDeck(list);
  const { savedRows } = vm;

  return (
    <>
      <div className={styles.deckTop}>
        <Button
          theme="secondary"
          size="small"
          onClick={() => vm.openSheet('filters')}
        >
          {t('deck.filters')}
        </Button>
        <Button
          theme="secondary"
          size="small"
          onClick={() => vm.openSheet('saved')}
        >
          {t('deck.saved', { count: savedRows.length })}
        </Button>
        <span className={styles.spacer} />
        <span className={styles.note}>{t('filters.count', { count: list.length })}</span>
      </div>
      <Deck
        cards={vm.cards}
        period={period}
        isOwn={vm.isOwn}
        onMove={vm.move}
        onUndo={vm.undo}
        empty={
          <>
            <h3>{t('deck.emptyTitle')}</h3>
            <p>{vm.anySeen ? t('deck.emptySeen') : t('deck.emptyNone')}</p>
            <div className={styles.deckTop}>
              {vm.anySkipped ? (
                <Button
                  theme="secondary"
                  size="small"
                  onClick={vm.again}
                >
                  {t('deck.again')}
                </Button>
              ) : null}
              {savedRows.length >= 2 ? (
                <Button
                  size="small"
                  onClick={() => vm.openSheet('saved')}
                >
                  {t('deck.compare')}
                </Button>
              ) : null}
            </div>
            {vm.moved ? null : empty}
          </>
        }
      />
      <Sheet
        open={vm.sheet === 'filters'}
        title={t('deck.filters')}
        onClose={vm.closeSheet}
      >
        {filters}
      </Sheet>
      <Sheet
        open={vm.sheet === 'saved'}
        title={t('deck.savedTitle')}
        onClose={vm.closeSheet}
      >
        {savedRows.length ? (
          <>
            <p className={styles.note}>{t('deck.pickNote', { max: COMPARE_MAX })}</p>
            <ul className={styles.slist}>
              {savedRows.map((v) => {
                const on = vm.isPicked(v);
                return (
                  <li key={v.address}>
                    <input
                      type="checkbox"
                      checked={on}
                      aria-label={t('deck.pick', { name: v.name })}
                      onChange={() => vm.pick(v)}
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
                      onClick={() => vm.unsave(v)}
                    >
                      {t('deck.remove')}
                    </button>
                  </li>
                );
              })}
            </ul>
            {vm.refused ? <p className={styles.note}>{t('deck.pickMax', { max: COMPARE_MAX })}</p> : null}
            {vm.picks.length >= 2 ? (
              <Link
                href={`/compare?v=${vm.picks.join(',')}`}
                className={buttonClass({ size: 'small' })}
              >
                {t('deck.compareN', { count: vm.picks.length })}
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
