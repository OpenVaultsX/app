'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { explorerUrl } from '@/lib/config/network';
import { factoryConstants as F } from '@/lib/contracts/generated/constants';
import { usePlatformTunables } from '@/lib/hooks/usePlatformTunables';
import { TradingMode } from '@/lib/types/vault';

import {
  formatBps,
  formatPpm,
  formatCompactUsd,
  formatDuration,
  formatFraction,
  formatUsd,
  shortAddress,
} from '@/lib/utils/format';

import { withdrawalFeeBps } from '@/lib/vaults/contract';
import { exposureCap } from '@/lib/vaults/discover';
import { drawdownStopOff } from '@/lib/vaults/math';

import InfoTip from '@/ui/InfoTip/InfoTip';

import styles from '../Factsheet.module.scss';

import type { Props } from './props';

const Terms: React.FC<Props> = ({ vault, details, stat }) => {
  const t = useTranslations('Factsheet');
  // The vault's own rules beside the platform's tunables of its factory.
  const tunables = usePlatformTunables(details.factory ?? undefined);
  const strict = details.state.mode === TradingMode.Strict;
  const cap = stat ? exposureCap(stat) : null;
  const explorer = explorerUrl('address', vault);
  /** The withdrawal fee to the platform, bps; null when the vault has none (no row). */
  const withdrawalFee = withdrawalFeeBps(details);
  const row = (k: string, v: React.ReactNode, help?: string, warn?: boolean) => (
    <tr
      key={k}
      className={clsx(warn && styles.warnRow)}
    >
      <th>
        {help ? (
          <span
            className={styles.hlp}
            title={help}
          >
            {k}
          </span>
        ) : (
          k
        )}
      </th>
      <td>{v}</td>
    </tr>
  );
  return (
    <>
      <table className={styles.kvt}>
        <tbody>
          {row(
            t('terms.mode'),
            strict ? t('terms.public') : t('terms.api'),
            strict ? t('terms.publicHelp') : t('terms.apiHelp'),
            !strict,
          )}
          {row(t('terms.payout'), t('terms.payoutValue'), t('terms.payoutHelp'))}
          {row(
            t('terms.stake'),
            stat?.leaderStake !== null && stat?.leaderStake !== undefined
              ? t('terms.stakeValue', {
                  pct: formatFraction(stat.leaderStake, 0),
                  usd: formatCompactUsd(stat.leaderStakeUsd ?? 0),
                })
              : '—',
            t('terms.stakeHelp'),
          )}
          {row(t('terms.performance'), formatBps(details.performanceFeeBps), t('terms.performanceHelp'))}
          {row(t('terms.entry'), formatBps(details.entryFeeBps), t('terms.entryHelp'))}
          {row(t('terms.platformEntry'), formatPpm(details.platformEntryFeePpm), t('terms.platformEntryHelp'))}
          {strict && details.features.tradeFee
            ? row(
                t('terms.tradeFee'),
                tunables ? t('terms.tradeFeeMarket', { fee: formatBps(tunables.platformTradeFeeBps) }) : '—',
                t('terms.tradeFeeHelp', { max: formatBps(Number(F.MAX_PLATFORM_TRADE_FEE_BPS)) }),
              )
            : null}
          {withdrawalFee !== null ? row(t('terms.close'), formatBps(withdrawalFee), t('terms.closeHelp')) : null}
          {row(
            t('terms.lockup'),
            details.lockupSeconds ? formatDuration(details.lockupSeconds) : t('terms.none'),
            t('terms.lockupHelp'),
          )}
          {row(t('terms.minShare'), formatBps(details.minLeaderShareBps), t('terms.minShareHelp'))}
          {row(
            t('terms.drawdown'),
            drawdownStopOff(details.maxDrawdownBps) ? t('terms.off') : formatBps(details.maxDrawdownBps),
            t('terms.drawdownHelp'),
          )}
          {strict
            ? row(
                t('terms.exposure'),
                cap === 'none' ? t('terms.noCap') : typeof cap === 'number' ? `${cap}x` : '—',
                t('terms.exposureHelp'),
              )
            : null}
          {strict ? row(t('terms.priceBand'), formatBps(details.priceBandBps), t('terms.priceBandHelp')) : null}
          {strict ? row(t('terms.order'), formatBps(details.maxOrderNotionalBps), t('terms.orderHelp')) : null}
          {strict ? row(t('terms.markets'), stat?.markets?.join(', ') || '—') : null}
          {row(t('terms.buffer'), formatBps(details.liquidityBufferBps), t('terms.bufferHelp'))}
          {row(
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
          )}
        </tbody>
      </table>
      <h4>
        {t('terms.platform')} <InfoTip label={t('terms.platformAbout')}>{t('terms.platformNote')}</InfoTip>
      </h4>
      <table className={styles.kvt}>
        <tbody>
          {row(
            t('terms.minWithdrawal'),
            tunables ? formatUsd(tunables.minWithdrawal) : '—',
            t('terms.minWithdrawalHelp', {
              min: formatUsd(F.MIN_MIN_WITHDRAWAL),
              max: formatUsd(F.MAX_MIN_WITHDRAWAL),
            }),
          )}
          {row(
            t('terms.taker'),
            tunables ? formatBps(tunables.takerFeeBps) : '—',
            t('terms.takerHelp', { min: formatBps(0), max: formatBps(Number(F.MAX_TAKER_FEE_BPS)) }),
          )}
          {row(
            t('terms.band'),
            tunables ? formatBps(tunables.closeBps) : '—',
            t('terms.bandHelp', { min: formatBps(Number(F.MIN_CLOSE_BPS)), max: formatBps(Number(F.MAX_CLOSE_BPS)) }),
          )}
          {row(
            t('terms.credit'),
            tunables ? t('terms.blocks', { n: tunables.coreCreditBlocks }) : '—',
            t('terms.creditHelp', { min: Number(F.MIN_CORE_CREDIT_BLOCKS), max: Number(F.MAX_CORE_CREDIT_BLOCKS) }),
          )}
          {strict
            ? row(
                t('terms.ttl'),
                tunables ? formatDuration(tunables.maxTraderTtl) : '—',
                t('terms.ttlHelp', {
                  min: formatDuration(Number(F.MIN_MAX_TRADER_TTL)),
                  max: formatDuration(Number(F.MAX_MAX_TRADER_TTL)),
                }),
              )
            : null}
        </tbody>
      </table>
    </>
  );
};

export default Terms;
