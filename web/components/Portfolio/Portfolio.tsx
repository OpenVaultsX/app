'use client';

import React, { useRef, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import { zeroAddress, type Address } from 'viem';
import { useAccount, useReadContract, useReadContracts } from 'wagmi';

import { vaultHref } from '@/components/AppShell/appPaths';
import { useSyncReport } from '@/components/SyncStatus/SyncStatus';
import Ticket from '@/components/Ticket/Ticket';
import WithdrawProgress from '@/components/Ticket/WithdrawProgress';
import KeyFigure, { KeyStrip } from '@/components/KeyFigure/KeyFigure';
import InkDot from '@/components/VaultArt/InkDot';
import { leaderName, ModeTag } from '@/components/VaultBits/VaultBits';
import VaultName from '@/components/VaultBits/VaultName';
import { Link } from '@/i18n/routing';
import { openVaultAbi } from '@/lib/contracts';
import { useNow } from '@/lib/hooks/useNow';
import { useWithdrawnVaults } from '@/lib/hooks/useStored';
import { useVaultStats } from '@/lib/hooks/useVaultStats';
import { useWithdrawFlow } from '@/lib/hooks/useWithdrawFlow';
import {
  formatCompactUsd,
  formatDuration,
  formatFraction,
  formatSignedFraction,
  formatSignedUsd,
  formatUsdValue,
  shortAddress,
} from '@/lib/utils/format';
import { sameAddress } from '@/lib/utils/address';
import { ledBy } from '@/lib/vaults/discover';
import type { VaultStats } from '@/lib/vaults/stats';
import Button, { buttonClass } from '@/ui/Button/Button';
import DotBar from '@/ui/DotBar/DotBar';

import styles from './Portfolio.module.scss';

/**
 * The wallet's money: withdrawals still in progress first (finished from here, as on the vault page: a waiting one
 * must not be lost on leaving that page), then value and result, holdings with their share of the portfolio and when
 * each can be withdrawn, and the vaults it leads.
 */
const Portfolio: React.FC = () => {
  const t = useTranslations('Portfolio');
  const { address } = useAccount();
  const { holdings, stats, wrapper, isLoading, sync } = useVaultStats();
  useSyncReport(sync);
  // The wallet's holdings are a HyperEVM read (shares, deposits through the account): until it answered once the
  // figures are placeholders, not an empty portfolio.
  const ready = sync.hyperevm?.answered !== false;
  const now = useNow(10_000);
  const dialog = useRef<HTMLDialogElement>(null);
  const [withdrawing, setWithdrawing] = useState<Address | null>(null);
  // A cancelled withdrawal's "try again": the ticket opens on withdraw with this band (bps).
  const [retryBand, setRetryBand] = useState<number | null>(null);
  const user = address ?? zeroAddress;
  const rows = address ? holdings(address) : [];
  const ours = rows.filter((r) => r.vault.mode !== 'hyperliquid');
  const locks = useReadContracts({
    contracts: ours.map(
      (r) => ({ address: r.vault.address, abi: openVaultAbi, functionName: 'lockedUntil', args: [user] }) as const,
    ),
    query: { enabled: Boolean(address) && ours.length > 0, refetchInterval: 30_000 },
  });
  const led = ledBy(stats, address);
  // Vaults the wallet withdrew from on this site: once the shares are gone they leave the holdings, while the
  // withdrawal may still wait for its USDC.
  const [withdrawn] = useWithdrawnVaults();
  const remembered = (address ? withdrawn[address.toLowerCase()] : undefined) ?? [];

  if (!address)
    return (
      <div className={styles.gate}>
        <InkDot
          seed="portfolio-gate"
          monthReturn={null}
          className={styles.gink}
        />
        <h3>{t('gate.title')}</h3>
        <p>{t('gate.body')}</p>
        <p className={styles.note}>{t('gate.hint')}</p>
      </div>
    );

  const lockOf = (vault: VaultStats) => {
    const i = ours.findIndex((r) => r.vault.address === vault.address);
    if (i < 0) return null;
    const until = Number(locks.data?.[i]?.result ?? 0n);
    const length = vault.lockupSeconds ?? 0;
    return until > now ? { left: until - now, served: length ? Math.max(0, 1 - (until - now) / length) : 0 } : null;
  };
  const total = rows.reduce((sum, r) => sum + r.value, 0);
  const known = rows.filter((r) => r.result);
  // The result over what was put in (gross), the one definition every page uses (lib/math/depositors): a wallet that
  // put 1 000 in and took 900 out is not up 50 % on the 100 left.
  const putIn = known.reduce((sum, r) => sum + (r.result?.putIn ?? 0), 0);
  const earned = known.reduce((sum, r) => sum + (r.result?.earned ?? 0), 0);
  const withdrawable = rows
    .filter((r) => r.vault.mode !== 'hyperliquid' && !lockOf(r.vault))
    .reduce((s, r) => s + r.value, 0);

  const open = (vault: Address) => {
    setWithdrawing(vault);
    dialog.current?.showModal();
  };
  // USDC the personal account holds outside any vault (a deposit Hyperliquid turned back, a withdrawal not sent on):
  // said plainly, with the way to the page that brings it back. A first deposit waiting to be put in is not this.
  const free = wrapper && wrapper.usd > 0 && !wrapper.pending ? wrapper : null;
  const freeTarget = free?.target ? stats.find((v) => sameAddress(v.address, free.target!)) : undefined;

  return (
    <div className={styles.page}>
      <InProgress
        vaults={[...ours.map((r) => r.vault.address), ...led.map((v) => v.address), ...(remembered as Address[])]}
        user={address}
        onRetry={(vault, band) => {
          setRetryBand(band);
          setWithdrawing(vault);
        }}
      />
      {!ready ? (
        <KeyStrip
          columns={3}
          className={styles.kpis}
        >
          {(['kpi.value', 'kpi.result', 'kpi.now'] as const).map((key) => (
            <KeyFigure
              key={key}
              label={t(key)}
              value="—"
              sub={' '}
            />
          ))}
        </KeyStrip>
      ) : rows.length === 0 ? (
        <div className={styles.gate}>
          <InkDot
            seed="portfolio-empty"
            monthReturn={null}
            className={styles.gink}
          />
          <h3>{isLoading ? t('loading') : t('empty.title')}</h3>
          {isLoading ? null : (
            <>
              <p>{t('empty.body')}</p>
              <Link
                href="/app"
                className={buttonClass()}
              >
                {t('empty.cta')}
              </Link>
            </>
          )}
        </div>
      ) : (
        <>
          <KeyStrip
            columns={3}
            className={styles.kpis}
          >
            <KeyFigure
              label={t('kpi.value')}
              value={formatUsdValue(total)}
              sub={t('kpi.valueSub', { count: rows.length, wallet: shortAddress(address) })}
            />
            <KeyFigure
              label={t('kpi.result')}
              value={known.length ? formatSignedUsd(earned) : '—'}
              sub={
                known.length
                  ? t('kpi.resultSub', { pct: formatSignedFraction(putIn > 0 ? earned / putIn : null, 1) })
                  : ''
              }
              tone={earned > 0 ? styles.up : earned < 0 ? styles.dn : undefined}
            />
            <KeyFigure
              label={t('kpi.now')}
              value={formatUsdValue(withdrawable)}
              sub={withdrawable < total - 0.01 ? t('kpi.nowLocked') : t('kpi.nowAll')}
            />
          </KeyStrip>
          {free ? (
            <section
              className={clsx(styles.card, styles.free)}
              role="status"
            >
              <header>
                <h3>{t('free.title', { amount: formatUsdValue(free.usd) })}</h3>
              </header>
              <div className={styles.flowBody}>
                <p>{t('free.body')}</p>
                <Link
                  href={freeTarget ? vaultHref(freeTarget) : `/hyperliquid/${free.target ?? ''}`}
                  className={buttonClass({ size: 'small' })}
                >
                  {t('free.action')}
                </Link>
              </div>
            </section>
          ) : null}
          <section className={styles.card}>
            <header>
              <h3>{t('holdings.title')}</h3>
            </header>
            <div className={styles.tw}>
              <table className={styles.tbl}>
                <thead>
                  <tr>
                    <th>{t('holdings.vault')}</th>
                    <th className={styles.n}>{t('holdings.deposited')}</th>
                    <th className={styles.n}>{t('holdings.value')}</th>
                    <th>{t('holdings.allocation')}</th>
                    <th className={styles.n}>{t('holdings.result')}</th>
                    <th>{t('holdings.withdrawable')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map(({ vault, value, result }) => {
                    const share = total ? value / total : 0;
                    const lock = vault.mode === 'hyperliquid' ? null : lockOf(vault);
                    return (
                      <tr key={vault.address}>
                        <td>
                          <VaultName
                            vault={vault}
                            href={vaultHref(vault)}
                            cellLink
                            sub={
                              <>
                                {leaderName(vault)} <ModeTag vault={vault} />
                              </>
                            }
                          />
                        </td>
                        <td className={styles.n}>{result ? formatUsdValue(result.putIn - result.takenOut) : '—'}</td>
                        <td className={styles.n}>{formatUsdValue(value)}</td>
                        <td>
                          <div className={styles.dcell}>
                            <DotBar
                              value={value}
                              max={total || 1}
                              label={t('holdings.allocationLabel')}
                              text={t('holdings.allocationText', { pct: formatFraction(share, 0) })}
                            />
                            <span className={styles.num}>{formatFraction(share, 0)}</span>
                          </div>
                        </td>
                        <td className={clsx(styles.n, result && (result.earned >= 0 ? styles.up : styles.dn))}>
                          {result ? formatSignedFraction(result.result, 1) : '—'}
                        </td>
                        <td>
                          {vault.mode === 'hyperliquid' ? (
                            <span className={styles.note}>{t('holdings.onHl')}</span>
                          ) : (
                            <div className={styles.dcell}>
                              <DotBar
                                value={lock ? lock.served : 1}
                                max={1}
                                rows={2}
                                tone={lock ? 'warn' : 'up'}
                                label={t('holdings.lockLabel')}
                                text={
                                  lock ? t('holdings.lockText', { left: formatDuration(lock.left) }) : t('holdings.now')
                                }
                              />
                              <span className={styles.num}>
                                {lock ? t('holdings.in', { left: formatDuration(lock.left) }) : t('holdings.now')}
                              </span>
                            </div>
                          )}
                        </td>
                        <td className={styles.rowActs}>
                          <Link
                            href={vaultHref(vault)}
                            className={buttonClass({ theme: 'secondary', size: 'small' })}
                          >
                            {t('holdings.open')}
                          </Link>
                          {vault.mode !== 'hyperliquid' ? (
                            <Button
                              size="small"
                              theme="secondary"
                              disabled={Boolean(lock)}
                              title={lock ? t('holdings.lockText', { left: formatDuration(lock.left) }) : undefined}
                              onClick={() => open(vault.address)}
                            >
                              {t('holdings.withdraw')}
                            </Button>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
      {led.length ? (
        <section className={styles.card}>
          <header>
            <h3>{t('led.title')}</h3>
          </header>
          <div className={styles.tw}>
            <table className={styles.tbl}>
              <tbody>
                {led.map((v) => (
                  <tr key={v.address}>
                    <td>
                      <VaultName
                        vault={v}
                        href={vaultHref(v)}
                        cellLink
                        sub={<ModeTag vault={v} />}
                      />
                    </td>
                    <td className={styles.n}>{formatCompactUsd(v.tvl)}</td>
                    <td className={styles.n}>{t('led.depositors', { count: v.depositors ?? 0 })}</td>
                    <td className={styles.n}>{t('led.stake', { pct: formatFraction(v.leaderStake, 0) })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
      <dialog
        ref={dialog}
        className={styles.dialog}
        aria-label={t('holdings.withdraw')}
        onClick={(event) => event.target === dialog.current && dialog.current?.close()}
        onClose={() => setWithdrawing(null)}
      >
        <div className={styles.dialogPanel}>
          <button
            type="button"
            className={styles.close}
            aria-label={t('close')}
            onClick={() => dialog.current?.close()}
          >
            ×
          </button>
          {withdrawing ? (
            <Ticket
              vault={withdrawing}
              initialSide="withdraw"
              initialBand={retryBand}
            />
          ) : null}
        </div>
      </dialog>
    </div>
  );
};

/** Withdrawals still in progress across the wallet's vaults: each vault's list, only where there is one. */
const InProgress: React.FC<{
  vaults: Address[];
  user: Address;
  onRetry: (vault: Address, bandBps: number) => void;
}> = ({ vaults, user, onRetry }) => {
  const unique = [...new Set(vaults.map((v) => v.toLowerCase()))] as Address[];
  return (
    <>
      {unique.map((vault) => (
        <VaultWithdrawals
          key={vault}
          vault={vault}
          user={user}
          onRetry={(band) => onRetry(vault, band)}
        />
      ))}
    </>
  );
};

const VaultWithdrawals: React.FC<{ vault: Address; user: Address; onRetry: (bandBps: number) => void }> = ({
  vault,
  user,
  onRetry,
}) => {
  const t = useTranslations('Portfolio');
  const state = useReadContract({ address: vault, abi: openVaultAbi, functionName: 'state' });
  const name = useReadContract({ address: vault, abi: openVaultAbi, functionName: 'name' });
  const flow = useWithdrawFlow(vault, state.data?.nextWithdrawalId, user);
  if (!flow.items.length) return null;
  return (
    <section className={clsx(styles.card, styles.flow)}>
      <header>
        <h3>{t('progress', { name: name.data ?? shortAddress(vault) })}</h3>
      </header>
      <div className={styles.flowBody}>
        <WithdrawProgress
          flow={flow}
          onRetry={onRetry}
        />
      </div>
    </section>
  );
};

export default Portfolio;
