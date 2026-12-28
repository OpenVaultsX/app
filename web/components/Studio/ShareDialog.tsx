'use client';

import React, { useRef, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import InkDot from '@/components/VaultArt/InkDot';
import { leaderName } from '@/components/VaultBits/VaultBits';
import { Link } from '@/i18n/routing';
import { formatBps, formatFraction, formatSignedFraction, shortAddress } from '@/lib/utils/format';
import { hasMonth } from '@/lib/vaults/discover';
import Button, { buttonClass } from '@/ui/Button/Button';

import type { StudioProps } from './Studio';
import styles from './Studio.module.scss';

type Card = {
  format: 'wide' | 'square' | 'story';
  metric: 'month' | 'since';
  theme: 'paper' | 'night';
  drawdown: boolean;
  stake: boolean;
};

/**
 * The Share button of the studio and its dialog: the vault's link to copy, a share card to screenshot (format,
 * headline number, theme; max drawdown on by default), and the way to the showcase whose name, headline and avatar
 * the cards use.
 */
const ShareDialog: React.FC<StudioProps> = ({ vault, details, stat }) => {
  const t = useTranslations('Studio');
  const dialog = useRef<HTMLDialogElement>(null);
  const [card, setCard] = useState<Card>({
    format: 'wide',
    metric: 'month',
    theme: 'paper',
    drawdown: true,
    stake: true,
  });
  const [copied, setCopied] = useState<string | null>(null);
  const link =
    typeof window === 'undefined'
      ? ''
      : `${window.location.origin}${window.location.pathname.split('/vault/')[0]}/vault/${vault}`;
  const fresh = !stat || !hasMonth(stat);
  const value = card.metric === 'since' ? (stat?.sinceLaunch ?? null) : (stat?.month ?? null);
  const facts = [
    card.drawdown && stat?.maxDrawdown != null ? t('card.drawdown', { pct: formatFraction(stat.maxDrawdown) }) : null,
    card.stake && stat?.leaderStake != null ? t('card.stake', { pct: formatFraction(stat.leaderStake, 0) }) : null,
    t('card.fee', { fee: formatBps(details.performanceFeeBps) }),
  ].filter(Boolean);
  const copy = (text: string, what: string) =>
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(what);
      setTimeout(() => setCopied(null), 1500);
    });
  const seg = <K extends keyof Card>(key: K, options: [Card[K], string][]) => (
    <span
      className={styles.seg}
      role="group"
    >
      {options.map(([v, label]) => (
        <button
          key={String(v)}
          type="button"
          aria-pressed={card[key] === v}
          className={clsx(card[key] === v && styles.on)}
          onClick={() => setCard((c) => ({ ...c, [key]: v }))}
        >
          {label}
        </button>
      ))}
    </span>
  );

  return (
    <>
      <Button
        size="small"
        onClick={() => dialog.current?.showModal()}
      >
        {t('share')}
      </Button>
      <dialog
        ref={dialog}
        className={clsx(styles.dialog, styles.shareDialog)}
        aria-label={t('card.title')}
        onClick={(event) => {
          if (event.target === dialog.current) dialog.current?.close();
        }}
      >
        <div className={styles.shareBody}>
          <div className={styles.shareHead}>
            <h3>{t('card.title')}</h3>
            <Button
              size="small"
              theme="secondary"
              onClick={() => dialog.current?.close()}
            >
              {t('close')}
            </Button>
          </div>
          <div className={styles.scardWrap}>
            <div
              className={clsx(
                styles.scard,
                card.format === 'square' && styles.sq,
                card.format === 'story' && styles.st,
                card.theme === 'night' && styles.night,
              )}
              role="img"
              aria-label={t('card.aria', { name: details.name })}
            >
              <InkDot
                seed={vault}
                monthReturn={stat?.month ?? null}
              />
              <div className={styles.sbody}>
                <span className={styles.sbrand}>
                  {t('card.brand', { mode: t(stat?.mode === 'api' ? 'card.api' : 'card.public') })}
                </span>
                <span className={styles.sname}>{details.name}</span>
                <span>{t('card.by', { leader: stat ? leaderName(stat) : shortAddress(details.state.leader) })}</span>
                <span className={clsx(styles.sbig, !fresh && ((value ?? 0) >= 0 ? styles.up : styles.dn))}>
                  {fresh ? t('card.new') : formatSignedFraction(value, 1)}
                  <small>
                    {fresh ? t('card.newSub') : card.metric === 'since' ? t('card.since') : t('card.month')}
                  </small>
                </span>
                <span className={styles.sfacts}>{facts.join(', ')}</span>
                <span className={styles.slink}>{link.replace(/^https?:\/\//, '')}</span>
              </div>
            </div>
          </div>
          <div className={styles.ctl}>
            <div className={styles.ctlRow}>
              <span className={styles.lab}>{t('card.format')}</span>
              {seg('format', [
                ['wide', t('card.wide')],
                ['square', t('card.square')],
                ['story', t('card.story')],
              ])}
            </div>
            <div className={styles.ctlRow}>
              <span className={styles.lab}>{t('card.headline')}</span>
              {seg('metric', [
                ['month', t('card.month')],
                ['since', t('card.since')],
              ])}
            </div>
            <div className={styles.ctlRow}>
              <span className={styles.lab}>{t('card.theme')}</span>
              {seg('theme', [
                ['paper', t('card.paper')],
                ['night', t('card.night')],
              ])}
            </div>
            <label>
              <input
                type="checkbox"
                checked={card.drawdown}
                onChange={(e) => setCard((c) => ({ ...c, drawdown: e.target.checked }))}
              />
              {t('card.showDrawdown')}
            </label>
            <label>
              <input
                type="checkbox"
                checked={card.stake}
                onChange={(e) => setCard((c) => ({ ...c, stake: e.target.checked }))}
              />
              {t('card.showStake')}
            </label>
          </div>
          <p className={styles.note}>{t('card.screenshot')}</p>
          <div className={styles.dialogActs}>
            <Link
              href={`/vault/${vault}/welcome#edit`}
              className={buttonClass({ theme: 'secondary', size: 'small' })}
            >
              {stat?.profile ? t('profile.edit') : t('profile.create')}
            </Link>
            <button
              type="button"
              className={buttonClass({ theme: 'secondary', size: 'small' })}
              onClick={() => copy(`${link}/welcome`, 'showcase')}
            >
              {copied === 'showcase' ? t('copied') : t('links.showcase')}
            </button>
            <Button
              size="small"
              onClick={() => copy(link, 'link')}
            >
              {copied === 'link' ? t('copied') : t('copyLink')}
            </Button>
          </div>
        </div>
      </dialog>
    </>
  );
};

export default ShareDialog;
