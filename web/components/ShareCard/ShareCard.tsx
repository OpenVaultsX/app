'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { DEFAULT_CARD, type CardFormat, type CardOptions, type CardTheme, type CardVault } from '@/lib/share/card';
import Button, { buttonClass } from '@/ui/Button/Button';
import Choice, { Choices } from '@/ui/Choice/Choice';

import styles from './ShareCard.module.scss';
import { useShareCard } from './useShareCard';

type Props = {
  /** The vault as the card shows it; the leader's name and headline may be ones not saved yet. */
  vault: CardVault;
  options?: CardOptions;
  /** More choices, under the format and the look. */
  children?: React.ReactNode;
  /** Said right above the buttons. */
  note?: React.ReactNode;
};

const FORMATS: readonly CardFormat[] = ['wide', 'square', 'story'];
const THEMES: readonly CardTheme[] = ['night', 'paper'];
/**
 * A vault's share card, drawn as the picture it will be posted as (three formats, two looks), with the ways to post
 * it: a post on X with the link, the picture as a file, the link. The link shows the same card by itself (app/og).
 */
const ShareCard: React.FC<Props> = ({ vault, options = DEFAULT_CARD, children, note }) => {
  const t = useTranslations('ShareCard');
  const vm = useShareCard(vault, options);
  const { format, theme, picture, shown, width, height, name } = vm;
  const choice = <T extends CardFormat | CardTheme>(
    label: string,
    value: T,
    all: readonly T[],
    set: (v: T) => void,
  ) => (
    <Choices
      variant="row"
      label={label}
    >
      {all.map((option) => (
        <Choice
          key={option}
          variant="row"
          name={label}
          checked={value === option}
          onPick={() => set(option)}
          title={t(option as CardFormat | CardTheme)}
        />
      ))}
    </Choices>
  );

  return (
    <div className={styles.share}>
      <div
        ref={vm.frame}
        className={styles.frame}
      >
        {picture ? (
          <img
            src={picture.src}
            width={width}
            height={height}
            className={styles[shown]}
            alt={t('aria', { name })}
          />
        ) : (
          <span
            className={clsx(styles.blank, styles[shown])}
            style={{ aspectRatio: `${width} / ${height}` }}
          />
        )}
      </div>
      <div className={styles.choices}>
        {choice(t('format'), format, FORMATS, vm.setFormat)}
        {choice(t('look'), theme, THEMES, vm.setTheme)}
      </div>
      {children}
      {note ? <p className={styles.note}>{note}</p> : null}
      <div className={styles.actions}>
        <a
          href={`https://x.com/intent/post?${vm.post}`}
          target="_blank"
          rel="noreferrer"
          className={buttonClass()}
        >
          {t('postOnX')}
        </a>
        <Button
          theme="secondary"
          disabled={!picture}
          onClick={vm.save}
        >
          {t('save')}
        </Button>
        <Button
          theme="secondary"
          onClick={vm.copy}
        >
          {vm.copied ? t('copied') : t('copy')}
        </Button>
      </div>
      <p className={styles.link}>{vm.link}</p>
    </div>
  );
};

export default ShareCard;
