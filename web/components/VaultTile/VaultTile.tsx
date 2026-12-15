import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import Sparkline from '@/components/Sparkline/Sparkline';
import VaultArt from '@/components/VaultArt/VaultArt';
import { Link } from '@/i18n/routing';
import HyperliquidMark from '@/ui/HyperliquidMark/HyperliquidMark';
import { headline } from '@/lib/vaults/headline';
import type { ListedVault, SortKey } from '@/lib/vaults/listing';
import { formatCompactUsd, shortAddress } from '@/lib/utils/format';

import styles from './VaultTile.module.scss';

/**
 * A vault as a card with its own generative art (address + 30-day return). The art is a header with no text but the
 * source and the visitor's own share: the name and every figure sit below it on the card's colour, so they read the
 * same on any ink. Looks are picked in the settings menu (html[data-cards], html[data-art], html[data-print]).
 */
const VaultTile: React.FC<{ vault: ListedVault; sortKey?: SortKey; now: number }> = ({
  vault,
  sortKey = 'month',
  now,
}) => {
  const t = useTranslations('VaultList');
  // The card leads with what the list is sorted by; by value it keeps the 30-day return (the value is below).
  const lead = headline(vault, sortKey === 'tvl' ? 'month' : sortKey, now);
  const share = (value: number) => `${(value * 100).toFixed(value > 0 && value < 0.1 ? 1 : 0)}%`;
  // The same three figures on every card, a dash where one is unknown, so the cards of a row line up.
  const stats = [
    { label: t('tvl'), value: formatCompactUsd(vault.tvl) },
    {
      label: t('factsFollowers'),
      value: vault.followers == null ? '—' : vault.followersCapped ? `${vault.followers}+` : String(vault.followers),
    },
    { label: t('factsLeader'), value: vault.leaderShare == null ? '—' : share(vault.leaderShare) },
  ];

  return (
    <Link
      href={vault.source === 'openvaults' ? `/vault/${vault.address}` : `/hyperliquid/${vault.address}`}
      className={styles.tile}
      style={auraSpot(vault.address)}
    >
      <div className={styles.head}>
        <div className={styles.artLayer}>
          <VaultArt
            address={vault.address}
            monthReturn={vault.month}
          />
        </div>
        <div className={styles.veil} />
        <div className={styles.headContent}>
          <div className={styles.top}>
            <span className={styles.source}>
              {vault.source === 'hyperliquid' ? (
                <>
                  <HyperliquidMark className={styles.mark} />
                  {t('source.hyperliquid')}
                </>
              ) : (
                t('source.openvaults')
              )}
            </span>
            {vault.mine ? (
              <span className={styles.mine}>{t('mineOnCard', { amount: formatCompactUsd(vault.mine) })}</span>
            ) : null}
          </div>
        </div>
      </div>
      <div className={styles.body}>
        <div className={styles.about}>
          <div className={styles.title}>
            {vault.depositsClosed ? <span className={styles.closed}>{t('depositsClosed')}</span> : null}
            <h3 className={styles.name}>{vault.name}</h3>
          </div>
          <span className={styles.leader}>
            {t('by', { address: shortAddress(vault.leader) })}
            {vault.leaderFee != null ? `, ${t('factsFee')} ${share(vault.leaderFee)}` : null}
          </span>
        </div>
        <div className={styles.bottom}>
          <div>
            <span className={styles.label}>{t(`headline.${lead.key}`)}</span>
            <strong
              className={clsx(styles.return, lead.tone === 'up' && styles.up, lead.tone === 'down' && styles.down)}
            >
              {lead.text}
            </strong>
          </div>
          <div className={styles.spark}>
            <Sparkline values={vault.spark} />
          </div>
        </div>
        <ul className={styles.stats}>
          {stats.map((stat) => (
            <li key={stat.label}>
              <b>{stat.value}</b>
              <span>{stat.label}</span>
            </li>
          ))}
        </ul>
      </div>
    </Link>
  );
};

/** Where the "aura" card look shows the art: a spot of the card's own, fixed by its address. */
function auraSpot(address: string): React.CSSProperties {
  const at = (from: number) => parseInt(address.slice(from, from + 4), 16) || 0;
  return { '--aura-x': `${at(2) % 101}%`, '--aura-y': `${at(6) % 61}%` } as React.CSSProperties;
}

export default React.memo(VaultTile);
