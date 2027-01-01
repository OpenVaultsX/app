'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { vaultHref } from '@/components/AppShell/appPaths';
import { useDepositReason, useGapHint } from '@/components/VaultBits/useVaultBits';
import { Link } from '@/i18n/routing';
import {
  formatBps,
  formatCompactUsd,
  formatDrawdown,
  formatDuration,
  formatFraction,
  formatSignedFraction,
} from '@/lib/utils/format';
import type { DeckMove } from '@/lib/vaults/deck';
import { depositorsText, type Period } from '@/lib/vaults/discover';
import type { GapField, VaultStats } from '@/lib/vaults/stats';
import Button from '@/ui/Button/Button';

import { useDeck } from './useDeck';
import VaultCard from './VaultCard';
import styles from './Discover.module.scss';

type Props = {
  cards: VaultStats[];
  /** The period of the cards' headline figure and chart. */
  period: Period;
  /** Whether the front card is the connected wallet's own vault (Back it opens its studio). */
  isOwn: (vault: VaultStats) => boolean;
  onMove: (vault: VaultStats, move: DeckMove) => void;
  onUndo?: () => void;
  empty: React.ReactNode;
};

/**
 * The swipe deck (phones only): the front card follows the finger; left skips, right saves, up backs it (the vault's
 * deposit, or the studio of your own vault). Buttons and keys do the same: arrow keys or Enter, Space flips the card for
 * its figures, Z undoes. Without motion the card simply goes.
 */
const Deck: React.FC<Props> = ({ cards, period, isOwn, onMove, onUndo, empty }) => {
  const t = useTranslations('Discover');
  const depositReason = useDepositReason();
  const vm = useDeck({ cards, isOwn, onMove, onUndo });
  const { front, own } = vm;

  if (!front) return <div className={styles.dempty}>{empty}</div>;

  return (
    <div
      ref={vm.root}
      className={styles.deck}
      tabIndex={0}
      aria-label={t('deck.label', { count: cards.length })}
    >
      <div className={styles.stack}>
        {cards
          .slice(0, 3)
          .reverse()
          .map((v, i, shown) => {
            const depth = shown.length - 1 - i;
            const top = depth === 0;
            return (
              <article
                key={v.address}
                className={clsx(styles.dcard, top && vm.dragging && styles.dragging)}
                style={
                  top
                    ? { transform: vm.frontTransform }
                    : { transform: `translateY(${depth * 10}px) scale(${1 - depth * 0.04})` }
                }
                aria-hidden={!top}
                {...(top ? vm.pointer : {})}
              >
                {top ? (
                  <>
                    <span
                      className={clsx(styles.stamp, styles.stampSkip)}
                      style={{ opacity: vm.stamp('skip') }}
                    >
                      {t('deck.skip')}
                    </span>
                    <span
                      className={clsx(styles.stamp, styles.stampSave)}
                      style={{ opacity: vm.stamp('save') }}
                    >
                      {t('deck.save')}
                    </span>
                    <span
                      className={clsx(styles.stamp, styles.stampBack)}
                      style={{ opacity: vm.stamp('back') }}
                    >
                      {own ? t('deck.studio') : t('deck.back')}
                    </span>
                  </>
                ) : null}
                {top && vm.flipped ? (
                  <CardBack vault={v} />
                ) : (
                  <VaultCard
                    vault={v}
                    look="chart"
                    period={period}
                    bare
                  />
                )}
              </article>
            );
          })}
      </div>
      {cards.length ? <p className={styles.dcount}>{t('deck.count', { n: 1, total: cards.length })}</p> : null}
      <div className={styles.dacts}>
        <Button
          theme="secondary"
          size="small"
          disabled={!onUndo}
          onClick={onUndo}
          aria-label={t('deck.undoLabel')}
        >
          {t('deck.undo')}
        </Button>
        <Button
          theme="secondary"
          onClick={() => vm.go('skip')}
          aria-label={t('deck.skipLabel')}
        >
          {t('deck.skip')}
        </Button>
        <Button
          onClick={() => vm.go('back')}
          disabled={!own && front.depositState !== 'open'}
          title={!own && front.depositState !== 'open' ? depositReason(front) : undefined}
        >
          {own ? t('deck.studioLong') : front.depositState === 'open' ? t('deck.backLong') : t('deck.refused')}
        </Button>
        <Button
          theme="secondary"
          onClick={() => vm.go('save')}
          aria-label={t('deck.saveLabel')}
        >
          {t('deck.save')}
        </Button>
        <Button
          theme="secondary"
          size="small"
          onClick={vm.flip}
          aria-pressed={vm.flipped}
        >
          {vm.flipped ? t('deck.front') : t('deck.details')}
        </Button>
      </div>
      <p className={styles.dhint}>{t('deck.hint')}</p>
    </div>
  );
};

/** The card's back: the figures behind the headline, and the way to the full page. */
const CardBack: React.FC<{ vault: VaultStats }> = ({ vault }) => {
  const t = useTranslations('Discover');
  const hint = useGapHint();
  const rows: [string, string, GapField?][] = [
    [t('stat.sinceLaunch'), formatSignedFraction(vault.sinceLaunch, 1), 'sinceLaunch'],
    [t('stat.maxDrawdown'), formatDrawdown(vault.maxDrawdown), 'maxDrawdown'],
    [t('stat.tvl'), formatCompactUsd(vault.tvl)],
    [t('stat.depositors'), depositorsText(vault), 'depositors'],
    [t('stat.inProfit'), formatFraction(vault.inProfit ?? null, 0), 'inProfit'],
    [t('stat.median'), formatSignedFraction(vault.medianResult ?? null, 1), 'medianResult'],
    [t('stat.stake'), formatFraction(vault.leaderStake, 0), 'leaderStake'],
    [t('stat.fee'), vault.feeBps === null ? '—' : formatBps(vault.feeBps), 'feeBps'],
    [
      t('deck.lockup'),
      vault.lockupSeconds === null ? '—' : vault.lockupSeconds ? formatDuration(vault.lockupSeconds) : t('deck.none'),
      'lockupSeconds',
    ],
    [t('deck.markets'), vault.markets?.join(', ') || (vault.mode === 'api' ? t('card.anyMarket') : '—')],
  ];
  return (
    <div className={styles.dback}>
      <h3>{vault.name}</h3>
      <table className={styles.dtbl}>
        <tbody>
          {rows.map(([k, v, field]) => (
            <tr key={k}>
              <th>{k}</th>
              <td title={field ? hint(vault, field) : undefined}>{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <Link href={vaultHref(vault)}>{t('deck.fullPage')}</Link>
    </div>
  );
};

export default Deck;
