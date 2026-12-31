'use client';

import React, { useEffect, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import { formatUnits, zeroAddress, type TransactionReceipt } from 'viem';
import { useReadContract } from 'wagmi';

import { AGENT_WITHDRAW_MARKETS, WITHDRAW_SLIPPAGE_BPS } from '@/lib/config/constants';
import { openVaultAbi } from '@/lib/contracts';
import { useCloseBands } from '@/lib/hooks/useCloseBands';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { useMarkets } from '@/lib/hooks/useMarkets';
import { useNow } from '@/lib/hooks/useNow';

import { usePlatformTunables } from '@/lib/hooks/usePlatformTunables';

import { useVaultActions } from '@/lib/hooks/useVaultActions';

import { useWithdrawPreview } from '@/lib/hooks/useWithdrawPreview';

import { TradingMode } from '@/lib/types/vault';
import {
  formatBps,
  formatDateTime,
  formatDuration,
  formatSharePrice,
  formatShares,
  formatUsd,
  parseAmount,
  USDC_DECIMALS,
} from '@/lib/utils/format';
import { sameAddress } from '@/lib/utils/address';
import { BPS, leaderWithdrawCap, PRICE_SCALE, sharesValue } from '@/lib/vaults/math';
import { closeMarketsFor, withdrawQuoteFor } from '@/lib/vaults/quotes';
import Button from '@/ui/Button/Button';
import DotBar from '@/ui/DotBar/DotBar';

import GasNotice from './GasNotice';
import { QUICK_PCTS, type SideProps } from './side';
import styles from './Ticket.module.scss';

type Props = SideProps & {
  onMade: (receipt: TransactionReceipt) => void;
};

const WithdrawSide: React.FC<Props> = ({ vault, details, position, user, price, onMade }) => {
  const t = useTranslations('Ticket');
  const actions = useVaultActions(vault);
  const core = useCoreAccount(vault);
  const marketList = useMarkets();
  const tunables = usePlatformTunables();
  const now = useNow(1_000);
  const [amount, setAmount] = useState('');
  const [all, setAll] = useState(false);
  const holder = user ?? zeroAddress;
  const locked = useReadContract({
    address: vault,
    abi: openVaultAbi,
    functionName: 'lockedUntil',
    args: [holder],
    query: { enabled: Boolean(user), refetchInterval: 15_000 },
  });
  const held = useReadContract({
    address: vault,
    abi: openVaultAbi,
    functionName: 'unclaimed',
    args: [holder],
    query: { enabled: Boolean(user), refetchInterval: 15_000 },
  });
  const { state } = details;
  const strict = state.mode === TradingMode.Strict;
  const shares = position?.shares ?? 0n;
  // USD typed in, as shares at the leaver's price; "All" takes every share exactly.
  const typedUsd = parseAmount(amount, USDC_DECIMALS);
  const wanted = all ? shares : price > 0n ? (typedUsd * PRICE_SCALE) / price : 0n;
  const [typed, setTyped] = useState(0n);
  useEffect(() => {
    const id = setTimeout(() => setTyped(wanted), 350);
    return () => clearTimeout(id);
  }, [wanted]);
  // An API vault's closing rounds reduce the perp markets with positions, the largest first, at most
  // AGENT_WITHDRAW_MARKETS of them (the rest is charged at the platform's default band).
  const closing = strict ? null : closeMarketsFor(core.data, marketList.data ?? [], AGENT_WITHDRAW_MARKETS);
  const markets = closing?.markets ?? [];
  // Each held market's closing band (the platform's per-market parameter): the slippage part of the charge.
  const heldAssets = (core.data?.positions ?? [])
    .map((p) => marketList.data?.find((m) => m.kind === 'perp' && m.coin === p.coin)?.asset)
    .filter((a): a is number => a !== undefined);
  const bands = useCloseBands(heldAssets);
  const preview = useWithdrawPreview(vault, user, typed, markets, state.nextWithdrawalId);

  if (!user)
    return (
      <p className={styles.tempty}>
        {t('wd.connect')}
        <br />
        {t('connectHint')}
      </p>
    );
  if (state.emergency) return <p className={styles.locked}>{t('wd.stopped')}</p>;
  // The wallet's share balance is a separate read: until it lands, "no shares" would be a wrong answer.
  if (!position)
    return (
      <p
        className={styles.tempty}
        role="status"
      >
        {t('wd.reading')}
      </p>
    );
  if (shares === 0n) return <p className={styles.tempty}>{t('wd.none')}</p>;

  const lockedUntil = Number(locked.data ?? 0n);
  const isLeader = sameAddress(user, state.leader);
  const leaderCap = isLeader
    ? leaderWithdrawCap({
        leaderShares: shares,
        supply: state.totalSupply,
        minShareBps: details.minLeaderShareBps,
        stopped: state.emergency,
      })
    : null;
  const value = sharesValue(shares, price);
  const quote = withdrawQuoteFor({
    shares: wanted,
    price,
    entryPrice: position?.entryPrice ?? 0n,
    isLeader,
    details,
    core: core.data,
    markets: marketList.data ?? [],
    bandOf: bands.bandOf,
    takerFeeBps: tunables?.takerFeeBps ?? 0,
  });
  const exact = typed === wanted && wanted > 0n ? (preview.data ?? null) : null;
  const assets = exact?.ok ? exact.assets : quote.assets;
  const closeCharge = exact?.ok ? exact.closeFee : quote.closeCharge;
  const belowMin = tunables && !all && wanted !== shares && quote.gross > 0n && quote.gross < tunables.minWithdrawal;
  const error =
    wanted > shares
      ? t('wd.tooMuch', { value: formatUsd(value) })
      : leaderCap !== null && wanted > leaderCap
        ? t('wd.leaderCap', { pct: details.minLeaderShareBps / 100, max: formatShares(leaderCap) })
        : belowMin
          ? t('wd.belowMin', { min: formatUsd(tunables.minWithdrawal) })
          : exact && !exact.ok
            ? t.has(`wd.errors.${exact.error}`)
              ? t(`wd.errors.${exact.error}`)
              : t('wd.errors.unknown')
            : null;

  if (lockedUntil > now) {
    const lockup = details.lockupSeconds || 1;
    const served = Math.max(0, Math.min(1, 1 - (lockedUntil - now) / lockup));
    return (
      <div className={styles.locked}>
        {t('wd.locked', {
          value: formatUsd(value),
          left: formatDuration(lockedUntil - now),
          date: formatDateTime(lockedUntil * 1000),
        })}
        <DotBar
          value={served}
          max={1}
          tone="warn"
          className={styles.lockd}
          label={t('wd.lockLabel')}
          text={t('wd.lockText', { pct: Math.round(served * 100) })}
        />
      </div>
    );
  }

  const submit = async () => {
    if (wanted === 0n) return;
    // Below this (a move since the quote) the withdrawal reverts and the shares stay.
    const minAssets = (assets * (BPS - WITHDRAW_SLIPPAGE_BPS)) / BPS;
    const receipt = await actions.withdraw(wanted, minAssets, markets);
    if (receipt) {
      onMade(receipt);
      setAmount('');
      setAll(false);
    }
  };

  const feesBps = (tunables?.takerFeeBps ?? 0) + details.closeFeeBps;

  return (
    <>
      {(held.data ?? 0n) > 0n ? (
        <div className={styles.alert}>
          {t('wd.held', { amount: formatUsd(held.data ?? 0n) })}
          <Button
            size="small"
            theme="secondary"
            loading={actions.pending}
            onClick={() => actions.claimHeld(user)}
          >
            {t('wd.heldClaim')}
          </Button>
        </div>
      ) : null}
      <GasNotice vault={vault} />
      <div className={styles.alab}>
        <label htmlFor="withdraw-amount">{t('amount')}</label>
        <span className={styles.num}>{t('wd.hold', { value: formatUsd(value) })}</span>
      </div>
      <label className={clsx(styles.amt, error && styles.bad)}>
        <input
          id="withdraw-amount"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0.00"
          value={all ? formatUnits(value, USDC_DECIMALS) : amount}
          onChange={(event) => {
            setAll(false);
            setAmount(event.target.value.replace(/[^0-9.]/g, ''));
          }}
          aria-label={t('wd.amountLabel')}
        />
        <span>USD</span>
      </label>
      <div className={styles.quick}>
        {QUICK_PCTS.map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => {
              setAll(p === 100);
              setAmount(formatUnits((value * BigInt(p)) / 100n, USDC_DECIMALS));
            }}
          >
            {p === 100 ? t('all') : `${p}%`}
          </button>
        ))}
      </div>
      {error ? (
        <p
          className={clsx(styles.msg, styles.err)}
          role="alert"
        >
          {error}
        </p>
      ) : null}
      <div className={styles.recv}>
        <div className={styles.rl}>
          <span>{t('wd.receive')}</span>
          <b>{wanted > 0n ? formatUsd(assets) : '—'}</b>
          <small>{t('wd.restLater')}</small>
        </div>
        <dl className={styles.kv}>
          <dt>{t('wd.shares')}</dt>
          <dd>{formatShares(wanted)}</dd>
          <dt title={t('wd.priceHint')}>{t('wd.price')}</dt>
          <dd>{price ? formatSharePrice(price) : '—'}</dd>
          {quote.performanceFee > 0n ? (
            <>
              <dt>{t('wd.performanceFee')}</dt>
              <dd>−{formatUsd(quote.performanceFee)}</dd>
            </>
          ) : null}
          <dt
            title={t('wd.closeHint', {
              taker: formatBps(tunables?.takerFeeBps ?? 0),
              close: formatBps(details.closeFeeBps),
            })}
          >
            {t('wd.closeCharge')}
          </dt>
          <dd>{wanted > 0n ? `−${formatUsd(closeCharge)}` : '—'}</dd>
          <dt>{t('wd.platformFee')}</dt>
          <dd>{t('none')}</dd>
        </dl>
      </div>
      {wanted > 0n && quote.slices.length > 0 ? (
        <table
          className={styles.charges}
          aria-label={t('wd.chargesLabel')}
        >
          <thead>
            <tr>
              <th scope="col">{t('wd.chargeMarket')}</th>
              <th scope="col">{t('wd.chargeShare')}</th>
              <th scope="col">{t('wd.chargeBand')}</th>
              <th scope="col">{t('wd.chargeCharge')}</th>
            </tr>
          </thead>
          <tbody>
            {quote.slices.map((slice) => (
              <tr key={slice.label}>
                <th scope="row">{slice.label}</th>
                <td className={styles.num}>{formatUsd(slice.notional)}</td>
                <td className={styles.num}>{formatBps(slice.closeBps + feesBps)}</td>
                <td className={styles.num}>{formatUsd(slice.charge)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">{t('wd.chargeTotal')}</th>
              <td className={styles.num}>{formatUsd(quote.closedNotional)}</td>
              <td />
              <td className={styles.num}>{formatUsd(closeCharge)}</td>
            </tr>
          </tfoot>
        </table>
      ) : null}
      <Button
        fullwidth
        className={styles.cta}
        // Until the platform's fees and each market's band are read the quote, and so minAssets, would be off.
        disabled={wanted === 0n || Boolean(error) || !tunables || !bands.ready || typed !== wanted}
        loading={actions.pending}
        onClick={submit}
      >
        {t('wd.cta')}
      </Button>
      <p className={styles.why}>{t('wd.paidNote')}</p>
      {closing && closing.left > 0 ? (
        <p className={styles.why}>
          {t('wd.marketsCapped', {
            max: AGENT_WITHDRAW_MARKETS,
            left: closing.left,
            band: formatBps(bands.defaultBps),
          })}
        </p>
      ) : null}
      {actions.error ? <p className={clsx(styles.msg, styles.err)}>{actions.error}</p> : null}
    </>
  );
};

export default WithdrawSide;
