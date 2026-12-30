'use client';

import React, { useEffect, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import { formatUnits, zeroAddress, type TransactionReceipt } from 'viem';
import { useReadContract } from 'wagmi';

import {
  AGENT_WITHDRAW_MARKETS,
  WITHDRAW_BAND_DEFAULT_BPS,
  WITHDRAW_BAND_PRESETS_BPS,
  WITHDRAW_SLIPPAGE_BPS,
} from '@/lib/config/constants';
import { openVaultAbi } from '@/lib/contracts';
import { vaultConstants } from '@/lib/contracts/generated/constants';
import { useAutoSlippage } from '@/lib/hooks/useAutoSlippage';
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

const MIN_BAND = Number(vaultConstants.MIN_WITHDRAW_SLIPPAGE_BPS);
const MAX_BAND = Number(vaultConstants.MAX_WITHDRAW_SLIPPAGE_BPS);

/** "0.5" or "0.5%" typed as a band, in bps; null when it is not a number. */
const parseBand = (input: string): number | null => {
  const value = Number(input.replace('%', ''));
  return input.trim() !== '' && Number.isFinite(value) ? Math.round(value * 100) : null;
};
const bandText = (bps: number) => String(bps / 100);

type Props = SideProps & {
  onMade: (receipt: TransactionReceipt) => void;
  /** A band to start from (bps): a cancelled withdrawal's "try again" sets it. */
  initialBand: number | null;
};

const WithdrawSide: React.FC<Props> = ({ vault, details, position, user, price, onMade, initialBand }) => {
  const t = useTranslations('Ticket');
  const actions = useVaultActions(vault);
  const core = useCoreAccount(vault);
  const marketList = useMarkets();
  const tunables = usePlatformTunables();
  const now = useNow(1_000);
  const [amount, setAmount] = useState('');
  const [all, setAll] = useState(false);
  // The band of the closes: Auto (from the order books, lib/vaults/autoSlippage) unless the user sets one.
  const [bandMode, setBandMode] = useState<'auto' | 'manual'>('auto');
  const [bandInput, setBandInput] = useState(bandText(WITHDRAW_BAND_DEFAULT_BPS));
  useEffect(() => {
    if (initialBand !== null) {
      setBandInput(bandText(initialBand));
      setBandMode('manual');
    }
  }, [initialBand]);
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
  // Closes go out in request order, one withdrawal's at a time: a request ahead not read yet means this one's
  // closes wait for it. Its burned shares still count with the supply for the leader's cap (pendingBurned).
  const pendingAhead = useReadContract({
    address: vault,
    abi: openVaultAbi,
    functionName: 'pendingWithdrawals',
    query: { enabled: Boolean(user), refetchInterval: 5_000 },
  });
  const pendingBurned = useReadContract({
    address: vault,
    abi: openVaultAbi,
    functionName: 'pendingBurned',
    query: { enabled: Boolean(user), refetchInterval: 5_000 },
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
  // An API vault's closes: the perp markets with positions, the largest first, at most AGENT_WITHDRAW_MARKETS.
  const closing = strict ? null : closeMarketsFor(core.data, marketList.data ?? [], AGENT_WITHDRAW_MARKETS);
  const markets = closing?.markets ?? [];
  // Auto: the books walked for the closes of `typed` shares (sized on all of them: the performance fee's shares, if
  // any, make the real slices a little smaller, so this errs on the wide side), while the ticket is in Auto.
  const auto = useAutoSlippage({
    vault,
    core: core.data,
    markets: marketList.data,
    burned: typed,
    supply: state.totalSupply,
    perpAssets: strict ? null : markets,
    enabled: Boolean(user) && !state.emergency && bandMode === 'auto',
  });
  // The band of the closes within the contract's bounds; outside them, or while Auto reads, the button waits.
  const bandBps = bandMode === 'auto' ? (auto.data?.bps ?? null) : parseBand(bandInput);
  const bandOk = bandBps !== null && bandBps >= MIN_BAND && bandBps <= MAX_BAND;
  const band = bandOk ? bandBps : WITHDRAW_BAND_DEFAULT_BPS;
  const autoReading = bandMode === 'auto' && typed > 0n && !auto.data;
  const autoFallback = bandMode === 'auto' && (auto.data?.basis === 'depth' || auto.data?.basis === 'unread');
  const preview = useWithdrawPreview(vault, user, typed, band, markets, state.nextWithdrawalId);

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
        pendingBurned: pendingBurned.data ?? 0n,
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
    maxSlippageBps: band,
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
  const bandError =
    bandOk || bandMode === 'auto' ? null : t('wd.bandBounds', { min: formatBps(MIN_BAND), max: formatBps(MAX_BAND) });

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
    if (wanted === 0n || !bandOk) return;
    // Below this (a move since the quote) the withdrawal reverts and the shares stay.
    const minAssets = (assets * (BPS - WITHDRAW_SLIPPAGE_BPS)) / BPS;
    const receipt = await actions.withdraw(wanted, minAssets, band, markets);
    if (receipt) {
      onMade(receipt);
      setAmount('');
      setAll(false);
    }
  };

  const chargeBps = band + (tunables?.takerFeeBps ?? 0) + details.closeFeeBps;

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
      <div className={styles.alab}>
        <label
          htmlFor="withdraw-band"
          title={t('wd.bandHint')}
        >
          {t('wd.band')}
        </label>
        <span className={styles.num}>
          {bandMode === 'auto'
            ? bandOk
              ? t('wd.autoValue', { band: formatBps(band) })
              : t('wd.bandAuto')
            : bandOk
              ? formatBps(band)
              : '—'}
        </span>
      </div>
      <div className={clsx(styles.quick, styles.band)}>
        <button
          type="button"
          className={clsx(bandMode === 'auto' && styles.on)}
          aria-pressed={bandMode === 'auto'}
          onClick={() => setBandMode('auto')}
        >
          {t('wd.bandAuto')}
        </button>
        {WITHDRAW_BAND_PRESETS_BPS.map((preset) => (
          <button
            key={preset}
            type="button"
            className={clsx(bandMode === 'manual' && bandOk && band === preset && styles.on)}
            aria-pressed={bandMode === 'manual' && bandOk && band === preset}
            onClick={() => {
              setBandMode('manual');
              setBandInput(bandText(preset));
            }}
          >
            {formatBps(preset)}
          </button>
        ))}
        <label className={clsx(styles.bandIn, bandError && styles.bad)}>
          <input
            id="withdraw-band"
            inputMode="decimal"
            autoComplete="off"
            value={bandMode === 'auto' ? (bandOk ? bandText(band) : '') : bandInput}
            placeholder={bandMode === 'auto' ? t('wd.bandAuto') : undefined}
            onChange={(event) => {
              setBandMode('manual');
              setBandInput(event.target.value.replace(/[^0-9.]/g, ''));
            }}
            aria-label={t('wd.bandLabel')}
          />
          <span>%</span>
        </label>
      </div>
      {bandError ? (
        <p
          className={clsx(styles.msg, styles.err)}
          role="alert"
        >
          {bandError}
        </p>
      ) : autoFallback ? (
        <p
          className={styles.why}
          role="status"
        >
          {t(`wd.auto.${auto.data!.basis as 'depth' | 'unread'}`, { band: formatBps(band) })}
        </p>
      ) : autoReading ? (
        <p
          className={styles.why}
          role="status"
        >
          {t('wd.autoReading')}
        </p>
      ) : null}
      <div className={styles.recv}>
        <div className={styles.rl}>
          <span>{t('wd.receive')}</span>
          <b>{wanted > 0n ? formatUsd(assets) : '—'}</b>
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
              band: formatBps(band),
              taker: formatBps(tunables?.takerFeeBps ?? 0),
              close: formatBps(details.closeFeeBps),
            })}
          >
            {t('wd.closeCharge', { pct: formatBps(chargeBps) })}
          </dt>
          <dd>{wanted > 0n ? `−${formatUsd(closeCharge)}` : '—'}</dd>
          <dt>{t('wd.platformFee')}</dt>
          <dd>{t('none')}</dd>
        </dl>
      </div>
      {wanted > 0n && quote.closedNotional > 0n ? (
        <p className={styles.held}>
          {t('wd.chargeNote', { notional: formatUsd(quote.closedNotional), band: formatBps(band) })}
        </p>
      ) : null}
      <Button
        fullwidth
        className={styles.cta}
        // Until the platform's taker fee is read the quote, and so minAssets, would leave it out.
        disabled={wanted === 0n || Boolean(error) || !bandOk || !tunables || typed !== wanted}
        loading={actions.pending}
        onClick={submit}
      >
        {t('wd.cta')}
      </Button>
      <p className={styles.why}>
        {quote.sliceCount > 0 && strict ? t('wd.closesNote', { count: quote.sliceCount }) : t('wd.instantNote')}
      </p>
      {wanted > 0n && quote.closes && (pendingAhead.data ?? 0n) > 0n ? (
        <p className={styles.why}>{t('wd.queuedNote')}</p>
      ) : null}
      {closing && closing.left > 0 ? (
        <p className={styles.why}>{t('wd.marketsCapped', { max: AGENT_WITHDRAW_MARKETS, left: closing.left })}</p>
      ) : null}
      {actions.error ? <p className={clsx(styles.msg, styles.err)}>{actions.error}</p> : null}
    </>
  );
};

export default WithdrawSide;
