'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { vaultHref } from '@/components/AppShell/appPaths';
import InkDot from '@/components/VaultArt/InkDot';

import { LeaderMark, ModeTag } from '@/components/VaultBits/VaultBits';

import { Link } from '@/i18n/routing';

import { formatBps, formatCompactUsd, formatFraction, formatSignedFraction, formatUsdValue } from '@/lib/utils/format';
import { hasMonth, ledBy } from '@/lib/vaults/discover';

import styles from '../Factsheet.module.scss';

import type { Props } from './props';

const Leader: React.FC<Props> = ({ details, stat, all }) => {
  const t = useTranslations('Factsheet');
  const leader = details.state.leader;
  const others = ledBy(all, leader).filter((v) => v.address !== stat?.address);
  return (
    <div className={styles.lead}>
      <div className={styles.lh}>
        <LeaderMark vault={{ leader, profile: stat?.profile }} />
        <div>
          {stat?.profile ? <b>{stat.profile.name}</b> : null}
          <b className={styles.mono}>{leader}</b>
          <span>{t('leader.record', { days: stat?.ageDays ?? 0 })}</span>
        </div>
      </div>
      {stat?.profile?.pitch ? <p className={styles.leadPitch}>{stat.profile.pitch}</p> : null}
      <table className={styles.kvt}>
        <tbody>
          <tr>
            <th>{t('leader.own')}</th>
            <td>
              {stat?.leaderStake !== null && stat?.leaderStake !== undefined
                ? t('leader.ownValue', {
                    usd: formatUsdValue(stat.leaderStakeUsd ?? 0),
                    pct: formatFraction(stat.leaderStake, 1),
                  })
                : '—'}
            </td>
          </tr>
          <tr>
            <th>{t('leader.inProfit')}</th>
            <td>{formatFraction(stat?.inProfit ?? null, 0)}</td>
          </tr>
          <tr>
            <th>{t('leader.minShare')}</th>
            <td>{formatBps(details.minLeaderShareBps)}</td>
          </tr>
        </tbody>
      </table>
      {others.length ? (
        <>
          <h4>{t('leader.others')}</h4>
          <table className={styles.tbl}>
            <tbody>
              {others.map((o) => (
                <tr key={o.address}>
                  <td>
                    <Link
                      href={vaultHref(o)}
                      className={styles.vn}
                    >
                      <InkDot
                        seed={o.address}
                        monthReturn={o.month}
                      />
                      <b>{o.name}</b>
                      <ModeTag vault={o} />
                    </Link>
                  </td>
                  <td className={clsx(styles.n, o.stopped ? styles.dn : (o.month ?? 0) >= 0 ? styles.up : styles.dn)}>
                    {o.stopped ? t('leader.stopped') : hasMonth(o) ? formatSignedFraction(o.month, 1) : t('leader.new')}
                  </td>
                  <td className={styles.n}>{formatCompactUsd(o.tvl)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
    </div>
  );
};

export default Leader;
