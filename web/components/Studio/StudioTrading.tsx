'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import { useReadContracts } from 'wagmi';

import { terminalHref } from '@/components/AppShell/appPaths';
import PositionsTable from '@/components/Positions/PositionsTable';
import { Link } from '@/i18n/routing';
import { OpenVault } from '@/lib/contracts';
import { vaultConstants } from '@/lib/contracts/generated/constants';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { useMarkets } from '@/lib/hooks/useMarkets';
import { marketLabel } from '@/lib/types/market';
import { TradingMode } from '@/lib/types/vault';
import { formatBps, formatMultiple, formatUsdValue, usdcToNumber } from '@/lib/utils/format';
import { exposureCap } from '@/lib/vaults/discover';
import { exposureNow } from '@/lib/vaults/studio';
import { buttonClass } from '@/ui/Button/Button';
import DotBar from '@/ui/DotBar/DotBar';

import type { StudioProps } from './Studio';
import EmptyState from '@/ui/EmptyState/EmptyState';
import styles from './Studio.module.scss';

const MAX_ACTIVE = Number(vaultConstants.MAX_ACTIVE);
/** Exposure past this share of the cap shows in the warning colour. */
const NEAR_CAP = 0.8;

/**
 * Trading: exposure as the contract checks it (open perp notional plus counted resting orders) against the vault's
 * cap, the active set against MAX_ACTIVE (Public vaults), the limits on every order, and the open positions.
 */
const StudioTrading: React.FC<StudioProps> = ({ vault, details, stat }) => {
  const t = useTranslations('Studio');
  const account = useCoreAccount(vault);
  const markets = useMarkets();
  const strict = details.state.mode === TradingMode.Strict;
  const reads = useReadContracts({
    contracts: [
      { address: vault, abi: OpenVault.restingOpen, functionName: 'restingOpen' },
      { address: vault, abi: OpenVault.activeMarkets, functionName: 'activeMarkets', args: [0] },
      { address: vault, abi: OpenVault.lists, functionName: 'lists' },
    ],
    query: { enabled: strict, refetchInterval: 15_000 },
  });
  const resting = reads.data?.[0]?.status === 'success' ? usdcToNumber(reads.data[0].result) : 0;
  const activePerps = reads.data?.[1]?.status === 'success' ? reads.data[1].result[0].length : null;
  const spots = reads.data?.[2]?.status === 'success' ? reads.data[2].result[2].length : null;
  const active = activePerps !== null && spots !== null ? activePerps + spots : null;
  const positions = account.data?.positions ?? [];
  const notional = positions.reduce((sum, p) => sum + p.positionValue, 0);
  const nav = usdcToNumber(details.netAssets ?? 0n);
  // As OpenVaultOps._addExposure: the perp notional of every dex the vault reads (ntlPos) and the counted resting
  // opening orders, over the NAV at the mark.
  const exposure = exposureNow(account.data?.exposure ?? notional, strict ? resting : 0, nav);
  const cap = stat ? exposureCap(stat) : strict ? null : 'offchain';
  const capX = typeof cap === 'number' ? cap : null;
  const label = (asset: number) => marketLabel(markets.data, asset);
  const hot = capX !== null && exposure.ofNav !== null && exposure.ofNav > capX * NEAR_CAP;

  return (
    <div className={styles.grid}>
      <section className={clsx(styles.card, styles.c4)}>
        <header>
          <h3>{t('trade.limits')}</h3>
        </header>
        <div className={styles.cb}>
          <div className={styles.row}>
            <span>{t('trade.exposure')}</span>
            <b className={clsx(styles.num, hot && styles.warn)}>
              {formatMultiple(exposure.ofNav)}
              {capX !== null ? ` ${t('trade.of', { x: capX })}` : ''}
            </b>
          </div>
          {capX !== null && exposure.ofNav !== null ? (
            <div className={styles.meter}>
              <DotBar
                value={exposure.ofNav}
                max={capX}
                tone={hot ? 'warn' : 'accent'}
                label={t('trade.exposure')}
                text={t('trade.exposureText', { x: exposure.ofNav.toFixed(2), cap: capX })}
              />
            </div>
          ) : null}
          <p className={styles.note}>
            {cap === 'offchain'
              ? t('trade.capApi')
              : cap === 'none'
                ? t('trade.capNone')
                : t('trade.capNote', { resting: formatUsdValue(resting) })}
          </p>
          <table className={styles.kvt}>
            <tbody>
              {strict ? (
                <>
                  <tr>
                    <th>{t('trade.active')}</th>
                    <td>{active === null ? '—' : t('trade.activeValue', { n: active, max: MAX_ACTIVE })}</td>
                  </tr>
                  <tr>
                    <th>{t('trade.listed')}</th>
                    <td>{details.markets.length}</td>
                  </tr>
                  <tr>
                    <th>{t('terms.band')}</th>
                    <td>{t('terms.bandValue', { pct: formatBps(details.priceBandBps) })}</td>
                  </tr>
                  <tr>
                    <th>{t('terms.orderCap')}</th>
                    <td>{t('terms.orderCapValue', { pct: formatBps(details.maxOrderNotionalBps) })}</td>
                  </tr>
                </>
              ) : (
                <tr>
                  <th>{t('terms.mode')}</th>
                  <td>{t('terms.apiNote')}</td>
                </tr>
              )}
            </tbody>
          </table>
          {strict ? <p className={styles.note}>{t('trade.contractNote')}</p> : null}
          {!details.state.emergency ? (
            <Link
              href={terminalHref(vault)}
              className={buttonClass({ size: 'small', className: styles.meter })}
            >
              {t('terminal')}
            </Link>
          ) : null}
        </div>
      </section>
      <section className={clsx(styles.card, styles.c8)}>
        <header>
          <h3>{t('trade.positions')}</h3>
          <span className={clsx(styles.note, styles.r)}>
            {positions.length ? t('trade.notional', { usd: formatUsdValue(notional) }) : ''}
          </span>
        </header>
        <div className={clsx(styles.cb, styles.tw)}>
          {positions.length ? (
            <PositionsTable positions={positions} />
          ) : (
            <EmptyState title={account.isLoading ? t('loading') : t('trade.none')}>
              {account.isLoading ? null : <p>{t('trade.noneBody')}</p>}
            </EmptyState>
          )}
          {strict && details.markets.length ? (
            <p className={styles.note}>{t('trade.listedAll', { list: details.markets.map(label).join(', ') })}</p>
          ) : null}
        </div>
      </section>
    </div>
  );
};

export default StudioTrading;
