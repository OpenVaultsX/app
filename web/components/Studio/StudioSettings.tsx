'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import ApiKeyPanel from '@/components/LeaderPanel/ApiKeyPanel';
import LeaderPanel from '@/components/LeaderPanel/LeaderPanel';
import { Link } from '@/i18n/routing';
import { explorerUrl } from '@/lib/config/network';
import { useMarkets } from '@/lib/hooks/useMarkets';
import { marketLabel } from '@/lib/types/market';
import { TradingMode } from '@/lib/types/vault';
import { formatBps, formatDate, formatDuration, shortAddress } from '@/lib/utils/format';
import { withdrawalFeeBps } from '@/lib/vaults/contract';
import { exposureCap } from '@/lib/vaults/discover';
import { drawdownStopOff } from '@/lib/vaults/math';
import { buttonClass } from '@/ui/Button/Button';
import InfoTip from '@/ui/InfoTip/InfoTip';

import BuilderCard from './BuilderCard';
import StopCard from './StopCard';
import type { StudioProps } from './Studio';
import styles from './Studio.module.scss';

/**
 * Settings as one ordered list, top to bottom in the order a leader needs them: the API key (API vaults), where the
 * vault's USDC is (with the hand moves and gas under Advanced), the builder fee, the profile cards show, the terms
 * fixed in the contract (read-only: they have no setter), and last the stop, behind typing the vault's name.
 */
const StudioSettings: React.FC<StudioProps> = ({ vault, details, stat }) => {
  const t = useTranslations('Studio');
  const markets = useMarkets();
  const strict = details.state.mode === TradingMode.Strict;
  const explorer = explorerUrl('address', vault);
  const marketNames = details.markets.map((asset) => marketLabel(markets.data, asset)).join(', ');
  const cap = stat ? exposureCap(stat) : null;
  /** The withdrawal fee to the platform, bps; null when the vault has none (no row). */
  const withdrawalFee = withdrawalFeeBps(details);
  const rows: [string, React.ReactNode, string?][] = [
    [t('terms.mode'), strict ? t('terms.public') : t('terms.api'), strict ? t('terms.publicNote') : t('terms.apiNote')],
    [t('terms.fee'), formatBps(details.performanceFeeBps), t('terms.feeNote')],
    [t('terms.entryFee'), formatBps(details.entryFeeBps)],
    ...(withdrawalFee !== null ? [[t('terms.closeFee'), formatBps(withdrawalFee)] as [string, string]] : []),
    [t('terms.lockup'), details.lockupSeconds ? formatDuration(details.lockupSeconds) : t('terms.none')],
    [t('terms.minShare'), formatBps(details.minLeaderShareBps), t('terms.minShareNote')],
    [t('terms.buffer'), formatBps(details.liquidityBufferBps)],
    [
      t('terms.drawdown'),
      drawdownStopOff(details.maxDrawdownBps) ? t('terms.off') : `−${formatBps(details.maxDrawdownBps)}`,
      t('terms.drawdownNote'),
    ],
    ...(strict
      ? ([
          [t('terms.markets'), marketNames || '—'],
          [
            t('terms.exposure'),
            cap === 'none' ? t('terms.noCap') : typeof cap === 'number' ? t('terms.cap', { x: cap }) : '—',
          ],
          [t('terms.band'), t('terms.bandValue', { pct: formatBps(details.priceBandBps) })],
          [t('terms.orderCap'), t('terms.orderCapValue', { pct: formatBps(details.maxOrderNotionalBps) })],
        ] as [string, React.ReactNode][])
      : []),
    [t('terms.created'), stat?.createdAt ? formatDate(stat.createdAt * 1000) : '—'],
    [
      t('terms.contract'),
      explorer ? (
        <a
          href={explorer}
          target="_blank"
          rel="noreferrer"
        >
          {shortAddress(vault)}
        </a>
      ) : (
        shortAddress(vault)
      ),
    ],
  ];

  const items: React.ReactNode[] = [
    !strict ? (
      <ApiKeyPanel
        key="key"
        vault={vault}
        details={details}
      />
    ) : null,
    <LeaderPanel
      key="money"
      vault={vault}
      details={details}
    />,
    <BuilderCard
      key="builder"
      vault={vault}
      strict={strict}
      stopped={details.state.emergency}
    />,
    <section
      key="profile"
      className={styles.card}
    >
      <header>
        <h3>
          {t('profile.title')} <InfoTip label={t('profile.about')}>{t('profile.note')}</InfoTip>
        </h3>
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
        <Link
          href={`/vault/${vault}/welcome#edit`}
          className={buttonClass({ theme: 'secondary', size: 'small', className: styles.meter })}
        >
          {stat?.profile ? t('profile.edit') : t('profile.create')}
        </Link>
      </div>
    </section>,
    <section
      key="terms"
      className={styles.card}
    >
      <header>
        <h3>
          {t('terms.title')} <InfoTip label={t('terms.about')}>{t('terms.fixedNote')}</InfoTip>
        </h3>
        <span className={clsx(styles.note, styles.r)}>{t('terms.readOnly')}</span>
      </header>
      <div className={styles.cb}>
        <table className={styles.kvt}>
          <tbody>
            {rows.map(([k, v, note]) => (
              <tr key={k}>
                <th>{k}</th>
                <td>
                  {v}
                  {note ? <small>{note}</small> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>,
    !details.state.emergency ? (
      <StopCard
        key="stop"
        vault={vault}
        name={details.name}
      />
    ) : null,
  ].filter(Boolean);

  return (
    <ol className={styles.settings}>
      {items.map((item, i) => (
        <li key={i}>
          <span
            className={styles.stepNum}
            aria-hidden="true"
          >
            {i + 1}
          </span>
          {item}
        </li>
      ))}
    </ol>
  );
};

export default StudioSettings;
