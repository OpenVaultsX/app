'use client';

import React, { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useReadContract, useReadContracts } from 'wagmi';
import { formatUnits, type Address } from 'viem';

import ConnectButton from '@/components/ConnectButton/ConnectButton';
import UsdcShortfall from '@/components/FundWallet/UsdcShortfall';
import { useNow } from '@/lib/hooks/useNow';
import type { UserPosition, VaultDetails } from '@/lib/hooks/useVault';
import type { PayoutState } from '@/lib/hooks/useAutoPayout';
import { TradingMode } from '@/lib/types/vault';
import { DEPOSIT_PRICE_ROOM_BPS, WITHDRAW_SLIPPAGE_BPS } from '@/lib/config/constants';
import { openVaultAbi } from '@/lib/contracts';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { useOpenMarkets } from '@/lib/hooks/useOpenMarkets';
import {
  BPS,
  depositQuote,
  leaderWithdrawCap,
  MIN_USEFUL_DEPOSIT,
  performanceFeeShares,
  sharesValue,
  TAKER_FEE_BPS,
} from '@/lib/vaults/math';
import { depositCapFor, withdrawQuoteFor } from '@/lib/vaults/quotes';
import { txFlow } from '@/lib/txStatus';
import { useWithdrawPreview } from '@/lib/hooks/useWithdrawPreview';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import {
  SHARE_DECIMALS,
  USDC_DECIMALS,
  formatCompactUsd,
  formatDuration,
  formatShares,
  formatUsd,
  parseAmount,
} from '@/lib/utils/format';
import AmountSlider from '@/ui/AmountSlider/AmountSlider';
import Button from '@/ui/Button/Button';
import Card from '@/ui/Card/Card';
import Input from '@/ui/Input/Input';
import Tabs from '@/ui/Tabs/Tabs';

import styles from './InvestPanel.module.scss';

type Props = {
  vault: Address;
  details: VaultDetails;
  position: UserPosition | null;
  user?: Address;
  payout?: PayoutState;
  /** USD of the vault outside the share price (useOutsideFunds): a withdrawal now is paid without it. */
  outsideUsd?: number;
  /** The API key's history flags this vault (useVaultSuspicion): said again where people deposit. */
  suspicious?: boolean;
};
type Side = 'deposit' | 'withdraw';

const InvestPanel: React.FC<Props> = ({
  vault,
  details,
  position,
  user,
  payout,
  outsideUsd = 0,
  suspicious = false,
}) => {
  const t = useTranslations('InvestPanel');
  const actions = useVaultActions(vault);
  const core = useCoreAccount(vault);
  const now = useNow(1_000);
  const [side, setSide] = useState<Side>('deposit');
  const [amount, setAmount] = useState('');
  const { state } = details;
  const held = useReadContract({
    address: vault,
    abi: openVaultAbi,
    functionName: 'unclaimed',
    args: [user ?? '0x0000000000000000000000000000000000000000'],
    query: { enabled: Boolean(user), refetchInterval: 15_000 },
  });
  const leaderShares = useReadContract({
    address: vault,
    abi: openVaultAbi,
    functionName: 'balanceOf',
    args: [state.leader],
    query: { refetchInterval: 15_000 },
  });
  const openMarkets = useOpenMarkets(vault);
  const locked = useReadContract({
    address: vault,
    abi: openVaultAbi,
    functionName: 'lockedUntil',
    args: [user ?? '0x0000000000000000000000000000000000000000'],
    query: { enabled: Boolean(user), refetchInterval: 15_000 },
  });
  // The holder's own 10%-a-day allowance for withdrawals that close nothing.
  const holder = user ?? '0x0000000000000000000000000000000000000000';
  const unclosed = useReadContracts({
    contracts: [
      { address: vault, abi: openVaultAbi, functionName: 'unclosedOut', args: [holder] },
      { address: vault, abi: openVaultAbi, functionName: 'unclosedSince', args: [holder] },
    ],
    query: { enabled: Boolean(user), refetchInterval: 15_000 },
  });
  // The exact outcome of the withdrawal typed in, simulated against the chain (debounced while typing).
  const [typed, setTyped] = useState('');
  useEffect(() => {
    const id = setTimeout(() => setTyped(amount), 350);
    return () => clearTimeout(id);
  }, [amount]);
  const preview = useWithdrawPreview(
    vault,
    user,
    side === 'withdraw' ? parseAmount(typed, SHARE_DECIMALS) : 0n,
    details.state.nextWithdrawalId,
  );
  const price = details.sharePrice ?? 0n;

  if (!user || !position) {
    return (
      <Card title={t('title')}>
        <p className={styles.muted}>{t('connect')}</p>
        <ConnectButton />
      </Card>
    );
  }

  const decimals = side === 'deposit' ? USDC_DECIMALS : SHARE_DECIMALS;
  const value = parseAmount(amount, decimals);
  // The leader keeps minLeaderShareBps of every share counted unless the vault is stopped (see leaderWithdrawCap).
  const isLeader = user.toLowerCase() === state.leader.toLowerCase();
  const leaderCap = isLeader
    ? leaderWithdrawCap({
        leaderShares: position.shares,
        supply: state.totalSupply,
        minShareBps: details.minLeaderShareBps,
        stopped: state.emergency,
      })
    : null;
  // Deposits the contract would refuse because the leader is at their minimum share: said before anyone tries.
  const cap = leaderShares.data === undefined ? null : depositCapFor(details, leaderShares.data, isLeader);
  const depositsClosed = cap !== null && cap < MIN_USEFUL_DEPOSIT;
  const max =
    side === 'deposit'
      ? cap !== null && cap < position.usdcBalance
        ? cap
        : position.usdcBalance
      : leaderCap !== null && leaderCap < position.shares
        ? leaderCap
        : position.shares;
  // Only trust the simulation for the amount it was run with.
  const exact = side === 'withdraw' && typed === amount && value > 0n ? (preview.data ?? null) : null;
  const overLeaderCap = side === 'withdraw' && leaderCap !== null && value > leaderCap && value <= position.shares;
  const needsApproval = side === 'deposit' && value > position.usdcAllowance;
  // Shares locked after the latest deposit (the vault's lock-up): no withdrawal until then.
  const lockedUntil = Number(locked.data ?? 0n);
  const isLocked = lockedUntil > now;
  // After a stop nobody withdraws one by one: `distribute` pays every holder the same amount per share, in rounds.
  const blocked = side === 'deposit' ? state.emergency || depositsClosed : isLocked || state.emergency;

  // Shares at the live price, minted in the deposit itself (the contract refuses above `maxPrice`).
  const expectedShares = depositQuote({
    assets: value,
    price,
    entryFeeBps: details.entryFeeBps,
    platformEntryFeeBps: details.platformEntryFeeBps,
  }).shares;
  // What a withdrawal really pays: the contract first moves the performance fee on the withdrawer's own gain to the
  // leader and the platform, and if it is large or free margin cannot cover it, closes the withdrawer's share of
  // every position and charges the worst-case cost of that once.
  const quote = withdrawQuoteFor({
    shares: side === 'withdraw' ? value : 0n,
    entryPrice: position.entryPrice,
    isLeader,
    heldShares: position.shares,
    details,
    core: core.data,
    unclosedOut: unclosed.data?.[0]?.result ?? 0n,
    unclosedSince: Number(unclosed.data?.[1]?.result ?? 0n),
    now,
  });
  const { performanceFee, closeFee } = quote;
  const expectedAssets = quote.assets;
  const positionValue = sharesValue(position.shares, price);
  // What the whole position would pay out after the performance fee on the holder's gain.
  const positionFee = sharesValue(
    performanceFeeShares({
      shares: position.shares,
      price,
      entryPrice: position.entryPrice,
      performanceFeeBps: details.performanceFeeBps,
      isLeader,
    }),
    price,
  );

  // What the wallet will ask for, said before the button is pressed.
  const closing = side === 'withdraw' && (exact?.ok ? exact.closeFee > 0n : closeFee > 0n);
  const paidNow = side === 'withdraw' && exact?.ok === true && exact.paidNow;
  const prompts =
    side === 'deposit'
      ? needsApproval
        ? t('prompts.depositPermit')
        : t('prompts.deposit')
      : closing
        ? t('prompts.withdrawClosing')
        : paidNow
          ? t('prompts.withdrawNow')
          : t('prompts.withdraw');

  const submit = async () => {
    if (value === 0n) return;
    if (side === 'deposit') {
      // Above this price (a move since the quote) the deposit reverts instead of buying in higher.
      const maxPrice = (price * (BPS + DEPOSIT_PRICE_ROOM_BPS)) / BPS;
      let sent = needsApproval
        ? await actions.depositWithPermit(value, maxPrice)
        : await actions.deposit(value, maxPrice);
      // A wallet that cannot sign permits: the old way, approve and then deposit.
      if (!sent && needsApproval && actions.permitFailed()) {
        txFlow.start(2);
        sent = (await actions.approveUsdc(value)) && (await actions.deposit(value, maxPrice));
      }
      if (sent) setAmount('');
    } else {
      // Paid in the same transaction when HyperEVM holds the USDC; otherwise the page asks for the payout once the
      // USDC lands (a block or two), unless another transaction in the vault pays it first.
      txFlow.start(paidNow ? 1 : 2);
      // Below this (a move since the quote) the withdrawal reverts and the shares stay.
      const quoted = exact?.ok ? exact.assets : expectedAssets;
      if (await actions.withdraw(value, (quoted * (BPS - WITHDRAW_SLIPPAGE_BPS)) / BPS, openMarkets)) setAmount('');
    }
  };

  return (
    <Card title={t('title')}>
      {payout ? (
        <QueueStatus
          payout={payout}
          now={now}
        />
      ) : null}
      {(held.data ?? 0n) > 0n ? (
        <div className={styles.payout}>
          <span>{t('held', { amount: formatUsd(held.data ?? 0n) })}</span>
          <Button
            fullwidth
            loading={actions.pending}
            onClick={() => user && actions.claimHeld(user)}
          >
            {t('heldClaim')}
          </Button>
        </div>
      ) : null}
      <div className={styles.position}>
        <span>{t('yourShares')}</span>
        <strong>{formatShares(position.shares)}</strong>
        <span className={styles.muted}>
          ≈ {formatUsd(positionValue)}
          {positionFee > 0n ? ` (${t('afterProfitShare', { value: formatUsd(positionValue - positionFee) })})` : ''}
        </span>
      </div>

      <Tabs
        label={t('title')}
        value={side}
        options={[
          { value: 'deposit', label: t('deposit') },
          { value: 'withdraw', label: t('withdraw') },
        ]}
        onChange={(next) => {
          setSide(next);
          setAmount('');
        }}
      />

      <Input
        id="invest-amount"
        type="number"
        inputMode="decimal"
        placeholder="0.00"
        value={amount}
        onChange={(event) => setAmount(event.target.value)}
        suffix={
          <button
            type="button"
            className={styles.max}
            onClick={() => setAmount(formatUnits(max, decimals))}
          >
            {t('max')}
          </button>
        }
        hint={
          value > 0n
            ? side === 'deposit'
              ? t('youGetShares', { shares: formatShares(expectedShares) })
              : exact?.ok
                ? exact.closeFee > 0n
                  ? t('youGetExactAfterClose', { assets: formatUsd(exact.assets), close: formatUsd(exact.closeFee) })
                  : t('youGetExact', { assets: formatUsd(exact.assets) })
                : performanceFee > 0n || closeFee > 0n
                  ? t('youGetUsdcAfterFees', {
                      assets: formatUsd(expectedAssets),
                      performance: formatUsd(performanceFee),
                      close: formatUsd(closeFee),
                    })
                  : t('youGetUsdc', { assets: formatUsd(expectedAssets) })
            : side === 'deposit'
              ? t('depositHint', { balance: formatUsd(position.usdcBalance) })
              : t('withdrawHint', { shares: formatShares(position.shares) })
        }
        error={
          side === 'deposit' && depositsClosed
            ? t('depositsClosed', { pct: details.minLeaderShareBps / 100 })
            : side === 'deposit' && cap !== null && value > cap && value <= position.usdcBalance
              ? t('depositCap', { max: formatUsd(cap), pct: details.minLeaderShareBps / 100 })
              : exact && !exact.ok
                ? t.has(`withdrawError.${exact.error}`)
                  ? t(`withdrawError.${exact.error}`, {
                      pct: details.minLeaderShareBps / 100,
                      max: formatShares(leaderCap ?? 0n),
                      min: formatUsd((exact.args[0] as bigint | undefined) ?? 0n),
                    })
                  : t('withdrawError.unknown')
                : overLeaderCap
                  ? t('leaderCap', { pct: details.minLeaderShareBps / 100, max: formatShares(leaderCap ?? 0n) })
                  : value > max
                    ? t('tooMuch')
                    : undefined
        }
      />
      <AmountSlider
        value={amount}
        onChange={setAmount}
        max={max}
        decimals={decimals}
        precision={side === 'deposit' ? 2 : 4}
        label={t('amountSlider')}
        maxLabel={t('max')}
      />
      {side === 'deposit' && !blocked ? <UsdcShortfall amount={value} /> : null}

      <Button
        fullwidth
        disabled={value === 0n || value > max || blocked || (side === 'withdraw' && exact?.ok === false)}
        loading={actions.pending}
        onClick={submit}
      >
        {side === 'deposit' ? t('depositNow') : t('withdrawNow')}
      </Button>
      {value > 0n && !blocked ? <p className={styles.muted}>{prompts}</p> : null}
      {side === 'deposit' && suspicious ? <p className={styles.error}>{t('suspicious')}</p> : null}
      {side === 'withdraw' && outsideUsd > 0 ? (
        <p className={styles.error}>{t('outsideWarning', { amount: formatCompactUsd(outsideUsd) })}</p>
      ) : null}
      {blocked && side === 'deposit' && state.emergency ? (
        <p className={styles.muted}>{t('emergencyBlocked')}</p>
      ) : null}
      {side === 'withdraw' && state.emergency ? <p className={styles.muted}>{t('emergencyWithdrawBlocked')}</p> : null}
      {side === 'withdraw' && isLocked ? (
        <p className={styles.muted}>
          {t('lockedUntil', {
            time: new Date(lockedUntil * 1000).toLocaleString('en-GB'),
            left: formatDuration(lockedUntil - now),
          })}
        </p>
      ) : null}
      <p className={styles.muted}>
        {side === 'deposit' ? (
          <>
            {details.platformEntryFeeBps > 0
              ? t('depositNoteWithPlatform', {
                  fee: (details.entryFeeBps / 100).toString(),
                  platform: (details.platformEntryFeeBps / 100).toString(),
                })
              : t('depositNote', { fee: (details.entryFeeBps / 100).toString() })}
            {details.lockupSeconds > 0 ? ` ${t('lockupNote', { time: formatDuration(details.lockupSeconds) })}` : null}
          </>
        ) : (
          t(state.mode === TradingMode.Strict ? 'withdrawNote' : 'withdrawNoteApi', {
            fee: (details.closeFeeBps / 100).toString(),
            held: ((details.closeSlippageBps + TAKER_FEE_BPS) / 100).toString(),
            taker: (TAKER_FEE_BPS / 100).toString(),
          })
        )}
      </p>
      {(actions.error ?? payout?.error) ? <p className={styles.error}>{actions.error ?? payout?.error}</p> : null}
    </Card>
  );
};

/** Where the wallet's unpaid withdrawal stands, with the button that pays it when it is due. */
const QueueStatus: React.FC<{ payout: PayoutState; now: number }> = ({ payout, now }) => {
  const t = useTranslations('InvestPanel');
  const { withdrawal, stage } = payout;
  if (!withdrawal || !stage) return null;
  const amount = formatUsd(withdrawal.assets);
  const text =
    stage === 'ready'
      ? t('queue.ready', { amount })
      : stage === 'closing'
        ? t('queue.closing', { amount, secs: Math.max(0, payout.retryAt - now) })
        : t('queue.coming', { amount });
  return (
    <div className={styles.payout}>
      <span>{text}</span>
      <Button
        fullwidth
        loading={payout.pending}
        onClick={payout.finish}
      >
        {t('queue.get', { amount })}
      </Button>
    </div>
  );
};

export default InvestPanel;
