'use client';

import React, { useState } from 'react';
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
 * Share & grow: a share card of the vault (format, headline number, theme, max drawdown on by default), the link to
 * post, and the showcase (name, pitch, avatar in VaultProfiles), which cards and pages show for the leader.
 */
const StudioShare: React.FC<StudioProps> = ({ vault, details, stat }) => {
  const t = useTranslations('Studio');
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
    <div className={styles.grid}>
      <section className={clsx(styles.card, styles.c7)}>
        <header>
          <h3>{t('card.title')}</h3>
          <span className={styles.r}>
            <Button
              size="small"
              onClick={() => copy(link, 'link')}
            >
              {copied === 'link' ? t('copied') : t('copyLink')}
            </Button>
          </span>
        </header>
        <div className={styles.cb}>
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
        </div>
      </section>
      <section className={clsx(styles.card, styles.c5)}>
        <header>
          <h3>{t('card.options')}</h3>
        </header>
        <div className={clsx(styles.cb, styles.ctl)}>
          <div>
            <span className={styles.lab}>{t('card.format')}</span>
            {seg('format', [
              ['wide', t('card.wide')],
              ['square', t('card.square')],
              ['story', t('card.story')],
            ])}
          </div>
          <div>
            <span className={styles.lab}>{t('card.headline')}</span>
            {seg('metric', [
              ['month', t('card.month')],
              ['since', t('card.since')],
            ])}
          </div>
          <div>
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
          <p className={styles.note}>{t('card.drawdownNote')}</p>
          <p className={styles.note}>{t('card.screenshot')}</p>
        </div>
      </section>
      <section className={clsx(styles.card, styles.c7)}>
        <header>
          <h3>{t('profile.title')}</h3>
        </header>
        <div className={styles.cb}>
          <table className={styles.kvt}>
            <tbody>
              <tr>
                <th>{t('profile.name')}</th>
                <td>{stat?.profile?.name || '—'}</td>
              </tr>
              <tr>
                <th>{t('profile.headline')}</th>
                <td>{stat?.profile?.headline || '—'}</td>
              </tr>
              <tr>
                <th>{t('profile.avatar')}</th>
                <td>{stat?.profile?.avatar ? t('profile.set') : t('profile.ink')}</td>
              </tr>
            </tbody>
          </table>
          <p className={styles.note}>{t('profile.note')}</p>
          <Link
            href={`/vault/${vault}/welcome#edit`}
            className={buttonClass({ theme: 'secondary', size: 'small', className: styles.meter })}
          >
            {stat?.profile ? t('profile.edit') : t('profile.create')}
          </Link>
        </div>
      </section>
      <section className={clsx(styles.card, styles.c5)}>
        <header>
          <h3>{t('links.title')}</h3>
        </header>
        <div className={styles.cb}>
          <dl className={styles.kv}>
            <dt>{t('links.page')}</dt>
            <dd>
              <button
                type="button"
                className={buttonClass({ theme: 'secondary', size: 'small' })}
                onClick={() => copy(link, 'page')}
              >
                {copied === 'page' ? t('copied') : t('copy')}
              </button>
            </dd>
            <dt>{t('links.showcase')}</dt>
            <dd>
              <button
                type="button"
                className={buttonClass({ theme: 'secondary', size: 'small' })}
                onClick={() => copy(`${link}/welcome`, 'showcase')}
              >
                {copied === 'showcase' ? t('copied') : t('copy')}
              </button>
            </dd>
          </dl>
          <p className={styles.note}>{t('links.note')}</p>
        </div>
      </section>
    </div>
  );
};

export default StudioShare;
