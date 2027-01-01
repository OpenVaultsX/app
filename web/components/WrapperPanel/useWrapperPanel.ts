'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { type Address, maxUint256 } from 'viem';
import { useConfig } from 'wagmi';

import { useDepositReason } from '@/components/VaultBits/useVaultBits';
import { writeContract } from '@/lib/contracts/write';
import { chain, usdcAddress } from '@/lib/config/network';
import { erc20Abi, VaultAccount, VaultAccountFactory } from '@/lib/contracts';
import { useNow } from '@/lib/hooks/useNow';
import { useTx } from '@/lib/hooks/useTx';
import { txFlow } from '@/lib/txStatus';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { useVaultAccount } from '@/lib/hooks/useVaultAccount';
import type { DepositVerdict } from '@/lib/math/deposits';
import type { Side } from '@/lib/types/vault';
import { isDepositRefused, requireDepositOpen } from '@/lib/vaults/depositGate';
import { parseAmount, USDC_DECIMALS } from '@/lib/utils/format';
import { accountConstants, vaultAccountConstants } from '@/lib/contracts/generated/constants';

/** A deposit sent from this page reaches the vault within seconds (HyperCore runs the vault transfer about 4 s
 *  after the block, knowledge V7); free USDC still on the account this long after it was not placed in the vault. */
const DEPOSIT_GRACE_S = 90;

/** HyperCore takes a vault deposit of at least $5 and a withdrawal that leaves nothing or at least $5 (knowledge V5,
 *  V6); the contract refuses anything else. A part leaves 50 cents more: HyperCore runs the transfer seconds after
 *  the block, and the equity moves meanwhile. */
const MIN_IN_VAULT = vaultAccountConstants.MIN_VAULT_BALANCE;
const LEAVE_IN_VAULT = MIN_IN_VAULT + 500_000n;

/** The visitor's account contract, as far as the amount checks need it. */
type AccountFacts = { equity: bigint; lockedUntil: number } | null | undefined;

/** What an amount typed in the panel comes to, and which rule it breaks, for the side shown. */
export function amountChecks({
  amount,
  feeBps,
  account,
  activeSide,
  usdcBalance,
  vaultFlat,
  now,
}: {
  amount: string;
  feeBps: number;
  account: AccountFacts;
  activeSide: Side;
  usdcBalance: bigint;
  vaultFlat: boolean;
  now: number;
}) {
  const value = parseAmount(amount, USDC_DECIMALS);
  const fee = (value * BigInt(feeBps)) / 10_000n;
  const first = !account;
  const tooSmall = first && value > 0n && value < accountConstants.MIN_FIRST_DEPOSIT;
  const laterTooSmall = !first && activeSide === 'deposit' && value > 0n && value - fee < MIN_IN_VAULT;
  const lockLeft = account ? Math.max(0, account.lockedUntil - now) : 0;
  const equity = account?.equity ?? 0n;
  const most = equity > LEAVE_IN_VAULT ? equity - LEAVE_IN_VAULT : 0n;
  const max = activeSide === 'deposit' ? usdcBalance : vaultFlat ? equity : most;
  const withdrawing = activeSide === 'withdraw' && value > 0n && value <= equity;
  const leavesTooLittle = withdrawing && value < equity && equity - value < LEAVE_IN_VAULT;
  const wholeWhileTrading = withdrawing && value === equity && !vaultFlat;
  return {
    value,
    fee,
    first,
    tooSmall,
    laterTooSmall,
    lockLeft,
    equity,
    most,
    max,
    leavesTooLittle,
    wholeWhileTrading,
  };
}

/**
 * The panel's state and actions: the visitor's account contract, the amount, the deposit and withdrawal, and the
 * claim, invest and collect prompts the wallet gets on its own.
 */
export function useWrapperPanel({ target, deposits }: { target: Address; deposits: DepositVerdict }) {
  const t = useTranslations('WrapperPanel');
  const tx2 = useTranslations('Tx');
  const depositReason = useDepositReason()({ depositReason: deposits.reason });
  const open = deposits.state === 'open';
  const config = useConfig();
  const tx = useTx();
  const claimTx = useTx();
  const now = useNow(5_000);
  const { user, factory, account, feeBps, paused, usdcBalance, allowance } = useVaultAccount(target);
  // A whole withdrawal goes through only at the exact equity of the moment HyperCore runs it, a few seconds after the
  // block: while the vault holds positions that almost never matches (knowledge V7, risk R20).
  const { data: targetCore } = useCoreAccount(target, true);
  const vaultFlat = targetCore ? targetCore.positions.length === 0 : false;
  const [side, setSide] = useState<Side>('deposit');
  const [amount, setAmount] = useState('');

  // Money that came back from Hyperliquid waits in the account contract; pay it out without another click, asking
  // the wallet once per amount (the button below stays if the user declines).
  const claimAddress = account && account.claimable > 0n ? account.address : null;
  const claimable = account?.claimable ?? 0n;
  const asked = useRef(new Set<string>());
  const { run: runClaim, pending: claiming } = claimTx;
  const claim = useCallback(() => {
    if (!claimAddress) return;
    void runClaim(
      () =>
        writeContract(config, {
          address: claimAddress,
          abi: VaultAccount.claim,
          functionName: 'claim',
          chainId: chain.id,
        }),
      { title: tx2('claim.title'), note: tx2('claim.note') },
    );
  }, [claimAddress, runClaim, config, tx2]);
  useEffect(() => {
    if (!claimAddress || claiming) return;
    const key = `${claimAddress}:${claimable}`;
    if (asked.current.has(key)) return;
    asked.current.add(key);
    claim();
  }, [claimAddress, claimable, claiming, claim]);

  // The first deposit creates the account on HyperCore and can go into the vault only from the next block: ask the
  // wallet once to put it in (anyone may send this; the button below stays if the user declines).
  const investAddress = account?.pendingHere && account.onCore > 0n ? account.address : null;
  const investTx = useTx();
  const { run: runInvest, pending: investing } = investTx;
  const invest = useCallback(async () => {
    if (!investAddress) return;
    const equity = account?.equity ?? 0n;
    const sent = await runInvest(
      () =>
        writeContract(config, {
          address: investAddress,
          abi: VaultAccount.investPending,
          functionName: 'investPending',
          chainId: chain.id,
        }),
      { title: tx2('investPending.title'), note: tx2('investPending.note') },
    );
    if (sent) setDepositedAt({ equity, at: Math.floor(Date.now() / 1000) });
  }, [investAddress, account?.equity, runInvest, config, tx2]);
  useEffect(() => {
    if (!investAddress || investing) return;
    if (asked.current.has(`invest:${investAddress}`)) return;
    asked.current.add(`invest:${investAddress}`);
    void invest();
  }, [investAddress, investing, invest]);

  // Out of the vault, the money waits on HyperCore: HyperCore runs a vault transfer seconds after its block, so
  // `withdraw` cannot send it on. A deposit from this page is free USDC on HyperCore too until it reaches the vault,
  // so for DEPOSIT_GRACE_S after one nothing is offered unless the equity shows it arrived. Free USDC after that, or
  // without a deposit from this page, was not placed in any vault (a deposit HyperCore turned back, or a withdrawal
  // not sent on yet): it is shown as such, with the way back to the wallet (`collect`, then `claim`; owner only).
  const [depositedAt, setDepositedAt] = useState<{ equity: bigint; at: number } | null>(null);
  const equityNow = account?.equity;
  useEffect(() => {
    if (depositedAt !== null && equityNow !== undefined && equityNow !== depositedAt.equity) setDepositedAt(null);
  }, [equityNow, depositedAt]);
  const settling = depositedAt !== null && now - depositedAt.at < DEPOSIT_GRACE_S;
  const collectAddress = account && account.onCore > 0n && !account.pendingHere && !settling ? account.address : null;
  const collectAmount = account?.onCore ?? 0n;
  const collectTx = useTx();
  const { run: runCollect, pending: collecting } = collectTx;
  const collect = useCallback(() => {
    if (!collectAddress) return;
    void runCollect(
      () =>
        writeContract(config, {
          address: collectAddress,
          abi: VaultAccount.collect,
          functionName: 'collect',
          chainId: chain.id,
        }),
      { title: tx2('collect.title'), note: tx2('collect.note') },
    );
  }, [collectAddress, runCollect, config, tx2]);
  // The wallet is asked on its own only for a withdrawal started here (the user expects the second confirmation);
  // money found waiting on the account is shown with its button instead of a prompt out of nowhere.
  const [withdrew, setWithdrew] = useState(false);
  useEffect(() => {
    if (!collectAddress || collecting || !withdrew) return;
    const key = `collect:${collectAddress}:${collectAmount}`;
    if (asked.current.has(key)) return;
    asked.current.add(key);
    collect();
  }, [collectAddress, collectAmount, collecting, collect, withdrew]);

  // Without an open vault there is no deposit side: the withdraw side when there is equity, else nothing to fill in.
  const activeSide: Side = !open ? 'withdraw' : account && account.equity > 0n ? side : 'deposit';
  const [gateError, setGateError] = useState<string | null>(null);
  const { value, fee, first, tooSmall, laterTooSmall, lockLeft, most, max, leavesTooLittle, wholeWhileTrading } =
    amountChecks({ amount, feeBps, account, activeSide, usdcBalance, vaultFlat, now });

  const submit = async () => {
    if (!factory) return;
    if (activeSide === 'deposit') {
      // Read the vault's flags again right now: a vault that stopped taking deposits since the page loaded gets no
      // transaction (HyperCore would turn the money back into the account).
      setGateError(null);
      try {
        await requireDepositOpen(target);
      } catch (error) {
        setGateError(
          isDepositRefused(error) && error.verdict.state !== 'unknown' ? t('gateRefused') : t('gateUnknown'),
        );
        return;
      }
      txFlow.start(value > allowance ? 2 : 1);
      if (value > allowance) {
        const approved = await tx.run(
          () =>
            writeContract(config, {
              address: usdcAddress,
              abi: erc20Abi,
              functionName: 'approve',
              // Once: later deposits through us need one signature.
              args: [factory, maxUint256],
              chainId: chain.id,
            }),
          { title: tx2('approveUsdc.title'), note: tx2('approveUsdc.note') },
        );
        if (!approved) return;
      }
      const equity = account?.equity ?? 0n;
      const sent = await tx.run(
        () =>
          writeContract(config, {
            address: factory,
            abi: VaultAccountFactory.deposit,
            functionName: 'deposit',
            args: [target, value],
            chainId: chain.id,
          }),
        { title: tx2('hlDeposit.title'), note: tx2('hlDeposit.note') },
      );
      if (sent) {
        setAmount('');
        if (account) setDepositedAt({ equity, at: Math.floor(Date.now() / 1000) });
      }
    } else if (account) {
      const all = value >= account.equity;
      const sent = await tx.run(
        () =>
          writeContract(config, {
            address: account.address,
            abi: VaultAccount.withdraw,
            functionName: 'withdraw',
            args: [target, all ? 0n : value],
            chainId: chain.id,
          }),
        { title: tx2('hlWithdraw.title'), note: tx2('hlWithdraw.note') },
      );
      if (sent) {
        setAmount('');
        setWithdrew(true);
      }
    }
  };

  return {
    depositReason,
    open,
    user,
    factory,
    account,
    feeBps,
    paused,
    usdcBalance,
    allowance,
    vaultFlat,
    claimAddress,
    claimable,
    claiming,
    claim,
    claimError: claimTx.error,
    investAddress,
    investing,
    invest,
    collectAddress,
    collectAmount,
    collecting,
    collect,
    collectError: collectTx.error,
    withdrew,
    activeSide,
    amount,
    setAmount,
    chooseSide: (next: Side) => {
      setSide(next);
      setAmount('');
    },
    value,
    fee,
    first,
    tooSmall,
    laterTooSmall,
    lockLeft,
    most,
    max,
    leavesTooLittle,
    wholeWhileTrading,
    canSubmit: !(
      value === 0n ||
      value > max ||
      tooSmall ||
      laterTooSmall ||
      leavesTooLittle ||
      wholeWhileTrading ||
      (activeSide === 'withdraw' && lockLeft > 0) ||
      !factory
    ),
    submit,
    submitting: tx.pending,
    gateError,
    error: tx.error,
  };
}
