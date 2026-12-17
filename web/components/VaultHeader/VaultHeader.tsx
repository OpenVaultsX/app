'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { useAccount, useReadContract } from 'wagmi';
import type { Address } from 'viem';

import HeroFigures from '@/components/VaultHero/HeroFigures';
import VaultHero, { heroStyles } from '@/components/VaultHero/VaultHero';
import type { SuspicionLevel } from '@/lib/vaults/suspicion';
import { hyperliquidAppUrl } from '@/lib/config/network';
import { Link } from '@/i18n/routing';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import type { VaultDetails } from '@/lib/hooks/useVault';
import type { VaultHistory } from '@/lib/hooks/useVaultHistory';
import { useVaultProfile } from '@/lib/hooks/useVaultProfile';
import { returnOver } from '@/lib/performance/metrics';
import { isEmptyVault } from '@/lib/vaults/empty';
import { MIN_USEFUL_DEPOSIT } from '@/lib/vaults/math';
import { depositCapFor } from '@/lib/vaults/quotes';
import { openVaultAbi } from '@/lib/contracts';
import { TradingMode } from '@/lib/types/vault';
import { formatCompactUsd, formatSharePrice, shortAddress } from '@/lib/utils/format';

import ModePill from './ModePill';

type Props = {
  vault: Address;
  details: VaultDetails;
  history: VaultHistory | undefined;
  /** Opens the owner's settings; only the leader sees the button. */
  onSettings?: () => void;
  /** Opens the leader's API key panel (API vault). */
  onApiKey?: () => void;
  /** What the API key's history says about this vault (useVaultSuspicion). */
  suspicion?: SuspicionLevel;
};

const VaultHeader: React.FC<Props> = ({ vault, details, history, onSettings, onApiKey, suspicion = 'none' }) => {
  const t = useTranslations('VaultOverview');
  const { state } = details;
  const strict = state.mode === TradingMode.Strict;
  const tf = useTranslations('HeroFigures');
  const account = useCoreAccount(vault);
  const { address: user } = useAccount();
  const isLeader = user?.toLowerCase() === state.leader.toLowerCase();
  const showcase = useVaultProfile(vault);
  const leaderShares = useReadContract({
    address: vault,
    abi: openVaultAbi,
    functionName: 'balanceOf',
    args: [state.leader],
    query: { refetchInterval: 15_000 },
  });
  const cap = leaderShares.data === undefined ? null : depositCapFor(details, leaderShares.data, false);
  const depositsClosed = cap !== null && cap < MIN_USEFUL_DEPOSIT;
  const explorer = (address: Address) => `${hyperliquidAppUrl}/explorer/address/${address}`;
  const empty = isEmptyVault(details.netAssets);
  const points = empty ? [] : (history?.points ?? []);
  const onEvm = Number(state.idleAssets) / 1e6;

  return (
    <VaultHero
      address={vault}
      monthReturn={empty ? null : returnOver(points, 30 * 86_400)}
      monthCaption={empty ? t('emptyVault') : undefined}
      name={details.name}
      symbol={details.symbol}
      // Only the leader trades a vault, so only the leader gets the terminal.
      action={isLeader ? { href: `/vault/${vault}/trade`, label: t('openTerminal') } : undefined}
      extra={
        <>
          {/* The showcase, for everyone once the leader wrote one; the leader also gets the way to write it. */}
          {showcase.profile ? (
            <Link
              href={`/vault/${vault}/welcome`}
              className={heroStyles.ghost}
            >
              {t('showcase')}
            </Link>
          ) : null}
          {isLeader && showcase.available && showcase.profile !== undefined ? (
            <Link
              href={`/vault/${vault}/welcome#edit`}
              className={heroStyles.ghost}
            >
              {showcase.profile ? t('editShowcase') : t('createShowcase')}
            </Link>
          ) : null}
          {isLeader && onSettings ? (
            <>
              {onApiKey && !strict ? (
                <button
                  type="button"
                  className={heroStyles.ghost}
                  onClick={onApiKey}
                >
                  {t('apiKey')}
                </button>
              ) : null}
              <button
                type="button"
                className={heroStyles.ghost}
                onClick={onSettings}
              >
                {t('settings')}
              </button>
            </>
          ) : null}
        </>
      }
      tags={
        <>
          <ModePill details={details} />
          {state.emergency ? <span className={`${heroStyles.pill} ${heroStyles.danger}`}>{t('emergency')}</span> : null}
          {suspicion !== 'none' ? (
            <span
              className={`${heroStyles.pill} ${suspicion === 'suspicious' ? heroStyles.danger : heroStyles.warning}`}
            >
              {t(`suspicion.${suspicion}`)}
            </span>
          ) : null}
          {!state.emergency && depositsClosed ? (
            <span className={`${heroStyles.pill} ${heroStyles.warning}`}>{t('depositsClosed')}</span>
          ) : null}
        </>
      }
      meta={
        <>
          <span>
            {t('leader')}{' '}
            <a
              href={explorer(state.leader)}
              target="_blank"
              rel="noreferrer"
            >
              {shortAddress(state.leader)}
            </a>
          </span>
          <span>
            {t('sharePrice')} <b>{details.sharePrice !== null ? formatSharePrice(details.sharePrice) : '—'}</b>
          </span>
          <span>
            {t('account')}{' '}
            <a
              href={explorer(vault)}
              target="_blank"
              rel="noreferrer"
            >
              {shortAddress(vault)}
            </a>
          </span>
        </>
      }
      figures={
        <HeroFigures
          fees={{
            performance: details.performanceFeeBps / 10_000,
            entry: details.entryFeeBps / 10_000,
            close: details.closeFeeBps / 10_000,
          }}
          value={details.netAssets === null ? null : Number(details.netAssets) / 1e6}
          valueNote={
            <>
              <span>
                {tf('onCore')} <strong>{account.data ? formatCompactUsd(account.data.accountValue) : '—'}</strong>
              </span>
              <span>
                {tf('onEvm')} <strong>{formatCompactUsd(onEvm)}</strong>
              </span>
              {state.totalOwed > 0n ? (
                <span>
                  {tf('owed')} <strong>−{formatCompactUsd(Number(state.totalOwed) / 1e6)}</strong>
                </span>
              ) : null}
            </>
          }
          points={points}
          account={account.data}
          holders={history ? history.depositors.length : null}
        />
      }
    />
  );
};

export default VaultHeader;
