'use client';

import React, { useEffect, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import { formatUnits, zeroAddress, type Address, type TransactionReceipt } from 'viem';
import { useReadContract } from 'wagmi';

import UsdcShortfall from '@/components/FundWallet/UsdcShortfall';
import ReferralCodeField from '@/components/Referrals/ReferralCodeField';
import { DEPOSIT_PRICE_ROOM_BPS, WITHDRAW_SLIPPAGE_BPS } from '@/lib/config/constants';
import { openVaultAbi } from '@/lib/contracts';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { useNow } from '@/lib/hooks/useNow';
import { useOpenMarkets } from '@/lib/hooks/useOpenMarkets';
import { useStoredReferralCode } from '@/lib/hooks/useReferralCode';
import { useCodeOwner, useReferralAccount } from '@/lib/hooks/useReferrals';
import { usePlatformTunables } from '@/lib/hooks/usePlatformTunables';
import { useVault, type UserPosition, type VaultDetails } from '@/lib/hooks/useVault';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import { useWithdrawFlow } from '@/lib/hooks/useWithdrawFlow';
import { useWithdrawPreview } from '@/lib/hooks/useWithdrawPreview';
import { txFlow } from '@/lib/txStatus';
import { referralKey } from '@/lib/referrals/code';
import { TradingMode, type Side } from '@/lib/types/vault';
import {
  DATE_LOCALE,
  formatBps,
  formatPpm,
  formatDay,
  formatDuration,
  formatSharePrice,
  formatShares,
  formatUsd,
  parseAmount,
  shortAddress,
  USDC_DECIMALS,
} from '@/lib/utils/format';
import { sameAddress } from '@/lib/utils/address';
import { BPS, depositQuote, leaderWithdrawCap, MIN_USEFUL_DEPOSIT, PRICE_SCALE, sharesValue } from '@/lib/vaults/math';
import { depositCapFor, withdrawQuoteFor } from '@/lib/vaults/quotes';
import Button from '@/ui/Button/Button';
import DotBar from '@/ui/DotBar/DotBar';

import GasNotice from './GasNotice';
import styles from './Ticket.module.scss';
import WithdrawProgress from './WithdrawProgress';

type Props = { vault: Address; initialSide?: Side };

/** The amount shortcuts under each field, in percent of the balance (100: Max / All). */
const QUICK_PCTS = [25, 50, 75, 100] as const;

/**
 * The deposit and withdraw ticket of one of our vaults. A deposit is priced at the deposit side of quotePrices (its
 * `maxPrice` leaves DEPOSIT_PRICE_ROOM_BPS of room); a withdrawal at the leaver's side (its `minAssets` leaves
 * WITHDRAW_SLIPPAGE_BPS). After a withdrawal the page finishes it from the browser (useWithdrawFlow) and shows each
 * step; an unfinished one found later can be resumed.
 */
const Ticket: React.FC<Props> = ({ vault, initialSide = 'deposit' }) => {
  const t = useTranslations('Ticket');
  const { details, position, user, error: readError } = useVault(vault);
  const [side, setSide] = useState<Side>(initialSide);
  const flow = useWithdrawFlow(vault, details?.state.nextWithdrawalId, user);
  const quotes = useReadContract({
    address: vault,
    abi: openVaultAbi,
    functionName: 'quotePrices',
    query: { refetchInterval: 10_000 },
  });
  useEffect(() => setSide(initialSide), [initialSide]);
  // Never an empty box: until the vault's reads arrive say so, and if they fail say that (wagmi retries every 10 s).
  if (!details)
    return (
      <div className={styles.ticket}>
        <div className={styles.tbody}>
          <p
            className={readError ? styles.locked : styles.tempty}
            role="status"
          >
            {readError ? t('readFailed') : t('reading')}
          </p>
        </div>
      </div>
    );
  const holding = position && details.sharePrice ? sharesValue(position.shares, details.sharePrice) : 0n;
  const [depositPrice, withdrawPrice] = quotes.data ?? [details.sharePrice ?? 0n, details.sharePrice ?? 0n];

  return (
    <div
      className={styles.ticket}
      id="deposit"
    >
      <div
        className={styles.ttabs}
        role="tablist"
        aria-label={t('label')}
      >
        {(['deposit', 'withdraw'] as const).map((s) => (
          <button
            key={s}
            type="button"
            role="tab"
            aria-selected={side === s}
            className={clsx(side === s && styles.on)}
            onClick={() => setSide(s)}
          >
            {t(s)}
            {s === 'withdraw' && holding > 0n ? <span className={styles.num}>{formatUsd(holding)}</span> : null}
          </button>
        ))}
      </div>
      <div
        className={styles.tbody}
        role="tabpanel"
      >
        {flow.items.length ? <WithdrawProgress flow={flow} /> : null}
        {side === 'deposit' ? (
          <DepositSide
            vault={vault}
            details={details}
            position={position}
            user={user}
            price={depositPrice}
          />
        ) : (
          <WithdrawSide
            vault={vault}
            details={details}
            position={position}
            user={user}
            price={withdrawPrice}
            onMade={flow.startFrom}
          />
        )}
      </div>
    </div>
  );
};

type SideProps = {
  vault: Address;
  details: VaultDetails;
  position: UserPosition | null;
  user: Address | undefined;
  /** The side of quotePrices this form trades at (USDC per share, 18 decimals). */
  price: bigint;
};

const DepositSide: React.FC<SideProps> = ({ vault, details, position, user, price }) => {
  const t = useTranslations('Ticket');
  const actions = useVaultActions(vault);
  const [amount, setAmount] = useState('');
  const { state } = details;
  const leaderShares = useReadContract({
    address: vault,
    abi: openVaultAbi,
    functionName: 'balanceOf',
    args: [state.leader],
    query: { refetchInterval: 15_000 },
  });
  const now = useNow(60_000);
  // The referral code the visitor arrived with goes with their first deposit (it sets their referrer for every
  // vault); once they have a referrer the deposit carries no code.
  const referral = useReferralAccount(user === zeroAddress ? undefined : user);
  const [storedCode, setStoredCode] = useStoredReferralCode();
  const codeOwner = useCodeOwner(storedCode);
  // A vault of an earlier factory has no deposit with a code: none is sent to it and none asked for.
  const referrals = details.features.referralCodes;
  const sendCode = referrals && !referral.referrer && codeOwner.owner !== null ? referralKey(storedCode) : undefined;

  if (state.emergency) return <p className={styles.locked}>{t('dep.stopped')}</p>;

  const value = parseAmount(amount, USDC_DECIMALS);
  const isLeader = sameAddress(user, state.leader);
  const cap = leaderShares.data === undefined ? null : depositCapFor(details, leaderShares.data, isLeader);
  const closed = cap !== null && cap < MIN_USEFUL_DEPOSIT;
  const balance = position?.usdcBalance ?? 0n;
  const max = cap !== null && cap < balance ? cap : balance;
  const quote = depositQuote({
    assets: value,
    price,
    entryFeeBps: details.entryFeeBps,
    platformEntryFeePpm: details.platformEntryFeePpm,
  });
  const needsApproval = position ? value > position.usdcAllowance : true;
  const error = closed
    ? t('dep.closed', { pct: details.minLeaderShareBps / 100 })
    : cap !== null && value > cap && value <= balance
      ? t('dep.cap', { max: formatUsd(cap), pct: details.minLeaderShareBps / 100 })
      : user && value > balance
        ? t('dep.tooMuch', { balance: formatUsd(balance) })
        : null;
  const unlocks = details.lockupSeconds ? formatDay(now + details.lockupSeconds) : null;

  const submit = async () => {
    if (value === 0n || price === 0n) return;
    // Above this price (a move since the quote) the deposit reverts instead of buying in higher.
    const maxPrice = (price * (BPS + DEPOSIT_PRICE_ROOM_BPS)) / BPS;
    let sent = needsApproval
      ? await actions.depositWithPermit(value, maxPrice, sendCode)
      : await actions.deposit(value, maxPrice, sendCode);
    if (!sent && needsApproval && actions.permitFailed()) {
      txFlow.start(2);
      sent = (await actions.approveUsdc(value)) && (await actions.deposit(value, maxPrice, sendCode));
    }
    if (sent) setAmount('');
  };

  return (
    <>
      {details.state.mode === TradingMode.Agent ? (
        <div className={styles.alert}>{t('dep.trust', { leader: shortAddress(state.leader) })}</div>
      ) : null}
      <div className={styles.alab}>
        <label htmlFor="deposit-amount">{t('amount')}</label>
        <span className={styles.num}>
          {user ? t('dep.balance', { balance: formatUsd(balance) }) : t('dep.minimum')}
        </span>
      </div>
      <label className={clsx(styles.amt, error && styles.bad)}>
        <input
          id="deposit-amount"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0.00"
          value={amount}
          onChange={(event) => setAmount(event.target.value.replace(/[^0-9.]/g, ''))}
          aria-label={t('dep.amountLabel')}
        />
        <span>USDC</span>
      </label>
      <div className={styles.quick}>
        {QUICK_PCTS.map((p) => (
          <button
            key={p}
            type="button"
            disabled={!user || max === 0n}
            onClick={() => setAmount(formatUnits((max * BigInt(p)) / 100n, USDC_DECIMALS))}
          >
            {p === 100 ? t('max') : `${p}%`}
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
          <span>{t('dep.receive')}</span>
          <b>{value > 0n ? t('dep.shares', { shares: formatShares(quote.shares) }) : '—'}</b>
        </div>
        <dl className={styles.kv}>
          <dt title={t('dep.priceHint')}>{t('dep.price')}</dt>
          <dd>{price ? formatSharePrice(price) : '—'}</dd>
          <dt>{t('dep.platformFee', { fee: formatPpm(details.platformEntryFeePpm) })}</dt>
          <dd>{value > 0n ? formatUsd(quote.platformFee) : '—'}</dd>
          {details.entryFeeBps ? (
            <>
              <dt>{t('dep.entryFee', { fee: formatBps(details.entryFeeBps) })}</dt>
              <dd>{value > 0n ? formatUsd(quote.entryFee) : '—'}</dd>
            </>
          ) : null}
          <dt>{t('dep.lockup')}</dt>
          <dd>
            {details.lockupSeconds
              ? t('dep.lockupValue', { time: formatDuration(details.lockupSeconds), date: unlocks ?? '' })
              : t('none')}
          </dd>
          <dt>{t('dep.performanceFee')}</dt>
          <dd>{t('dep.performanceValue', { fee: formatBps(details.performanceFeeBps) })}</dd>
          {!referrals ? null : referral.referrer ? (
            <>
              <dt title={t('dep.referrerHint')}>{t('dep.referrer')}</dt>
              <dd>{shortAddress(referral.referrer)}</dd>
            </>
          ) : sendCode ? (
            <>
              <dt title={t('dep.referralHint')}>{t('dep.referral')}</dt>
              <dd>{storedCode}</dd>
            </>
          ) : null}
        </dl>
        {!referrals ? <p className={styles.msg}>{t('dep.referralEarlier')}</p> : null}
        {referrals && user !== zeroAddress && referral.ready && !referral.referrer ? (
          <ReferralCodeField
            id="deposit-referral"
            value={storedCode}
            onChange={setStoredCode}
            emptyHint={t('dep.referralEmpty')}
          />
        ) : null}
      </div>
      {user && value > 0n ? <UsdcShortfall amount={value} /> : null}
      <Button
        fullwidth
        className={styles.cta}
        disabled={!user || value === 0n || value > max || closed || price === 0n}
        loading={actions.pending}
        onClick={submit}
      >
        {t('dep.cta')}
      </Button>
      <p className={styles.why}>
        {!user ? t('connectHint') : value === 0n ? t('dep.enter') : needsApproval ? t('dep.permit') : t('dep.once')}
      </p>
      {actions.error ? <p className={clsx(styles.msg, styles.err)}>{actions.error}</p> : null}
    </>
  );
};

const WithdrawSide: React.FC<SideProps & { onMade: (receipt: TransactionReceipt) => void }> = ({
  vault,
  details,
  position,
  user,
  price,
  onMade,
}) => {
  const t = useTranslations('Ticket');
  const actions = useVaultActions(vault);
  const core = useCoreAccount(vault);
  const markets = useOpenMarkets(vault);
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
  const shares = position?.shares ?? 0n;
  // USD typed in, as shares at the leaver's price; "All" takes every share exactly.
  const typedUsd = parseAmount(amount, USDC_DECIMALS);
  const wanted = all ? shares : price > 0n ? (typedUsd * PRICE_SCALE) / price : 0n;
  const [typed, setTyped] = useState(0n);
  useEffect(() => {
    const id = setTimeout(() => setTyped(wanted), 350);
    return () => clearTimeout(id);
  }, [wanted]);
  const preview = useWithdrawPreview(vault, user, typed, state.nextWithdrawalId);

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
    takerFeeBps: tunables?.takerFeeBps ?? 0,
  });
  const exact = typed === wanted && wanted > 0n ? (preview.data ?? null) : null;
  const assets = exact?.ok ? exact.assets : quote.assets;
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
          date: new Date(lockedUntil * 1000).toLocaleString(DATE_LOCALE),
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
          <dt title={t('wd.closeHint')}>{t('wd.closeFee')}</dt>
          <dd>{wanted > 0n ? `−${formatUsd((exact?.ok ? exact.closeFee : quote.closeFee) - quote.heldBack)}` : '—'}</dd>
          {details.state.mode === TradingMode.Strict ? (
            <>
              <dt title={t('wd.heldHint', { keep: formatUsd(quote.unmeasuredKeep) })}>{t('wd.heldBack')}</dt>
              <dd>{wanted > 0n ? `−${formatUsd(quote.heldBack)}` : '—'}</dd>
            </>
          ) : null}
          <dt>{t('wd.platformFee')}</dt>
          <dd>{t('none')}</dd>
        </dl>
      </div>
      {details.state.mode === TradingMode.Strict && wanted > 0n && quote.heldBack > 0n ? (
        <p className={styles.held}>
          {t('wd.heldNow', { amount: formatUsd(quote.heldBack), keep: formatUsd(quote.unmeasuredKeep) })}
        </p>
      ) : null}
      <Button
        fullwidth
        className={styles.cta}
        // Until the platform's taker fee is read the quote, and so minAssets, would leave it out.
        disabled={wanted === 0n || Boolean(error) || !tunables}
        loading={actions.pending}
        onClick={submit}
      >
        {t('wd.cta')}
      </Button>
      <p className={styles.why}>
        {quote.sliceCount > 0 && details.state.mode === TradingMode.Strict
          ? t('wd.closesNote', { count: quote.sliceCount })
          : t('wd.instantNote')}
      </p>
      {actions.error ? <p className={clsx(styles.msg, styles.err)}>{actions.error}</p> : null}
    </>
  );
};

export default Ticket;
