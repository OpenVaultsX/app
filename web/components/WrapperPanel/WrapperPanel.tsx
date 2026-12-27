'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { formatUnits, type Address, maxUint256 } from 'viem';
import { useConfig } from 'wagmi';

import ConnectButton from '@/components/ConnectButton/ConnectButton';
import UsdcShortfall from '@/components/FundWallet/UsdcShortfall';
import { writeContract } from '@/lib/contracts/write';
import { chain, hyperliquidAppUrl, usdcAddress } from '@/lib/config/network';
import { erc20Abi, vaultAccountAbi, vaultAccountFactoryAbi } from '@/lib/contracts';
import { useNow } from '@/lib/hooks/useNow';
import { useTx } from '@/lib/hooks/useTx';
import { txFlow } from '@/lib/txStatus';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { useVaultAccount } from '@/lib/hooks/useVaultAccount';
import type { Side } from '@/lib/types/vault';
import { formatBps, formatDuration, formatUsd, parseAmount, USDC_DECIMALS } from '@/lib/utils/format';
import { accountConstants, vaultAccountConstants } from '@/lib/contracts/generated/constants';
import AmountSlider from '@/ui/AmountSlider/AmountSlider';
import Button, { buttonClass } from '@/ui/Button/Button';
import Card from '@/ui/Card/Card';
import InfoTip from '@/ui/InfoTip/InfoTip';
import Input from '@/ui/Input/Input';
import Tabs from '@/ui/Tabs/Tabs';

import styles from './WrapperPanel.module.scss';

type Props = { target: Address; lockDays: number };

/** HyperCore takes a vault deposit of at least $5 and a withdrawal that leaves nothing or at least $5 (knowledge V5,
 *  V6); the contract refuses anything else. A part leaves 50 cents more: HyperCore runs the transfer seconds after
 *  the block, and the equity moves meanwhile. */
const MIN_IN_VAULT = vaultAccountConstants.MIN_VAULT_BALANCE;
const LEAVE_IN_VAULT = MIN_IN_VAULT + 500_000n;

/**
 * Two ways into a native Hyperliquid vault: through the visitor's own account contract, straight from HyperEVM USDC
 * (platform fee), or from their Hyperliquid account on app.hyperliquid.xyz (no fee).
 */
const WrapperPanel: React.FC<Props> = ({ target, lockDays }) => {
  const t = useTranslations('WrapperPanel');
  const tx2 = useTranslations('Tx');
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
          abi: vaultAccountAbi,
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
          abi: vaultAccountAbi,
          functionName: 'investPending',
          chainId: chain.id,
        }),
      { title: tx2('investPending.title'), note: tx2('investPending.note') },
    );
    if (sent) setDepositedAt(equity);
  }, [investAddress, account?.equity, runInvest, config, tx2]);
  useEffect(() => {
    if (!investAddress || investing) return;
    if (asked.current.has(`invest:${investAddress}`)) return;
    asked.current.add(`invest:${investAddress}`);
    void invest();
  }, [investAddress, investing, invest]);

  // Out of the vault, the money waits on HyperCore: HyperCore runs a vault transfer seconds after its block, so
  // `withdraw` cannot send it on. Ask the wallet once per amount to send it (owner only). A deposit from this page is
  // free USDC on HyperCore too until it reaches the vault, so nothing is offered until the equity shows it.
  const [depositedAt, setDepositedAt] = useState<bigint | null>(null);
  const equityNow = account?.equity;
  useEffect(() => {
    if (depositedAt !== null && equityNow !== undefined && equityNow !== depositedAt) setDepositedAt(null);
  }, [equityNow, depositedAt]);
  const collectAddress =
    account && account.onCore > 0n && !account.pendingHere && depositedAt === null ? account.address : null;
  const collectAmount = account?.onCore ?? 0n;
  const collectTx = useTx();
  const { run: runCollect, pending: collecting } = collectTx;
  const collect = useCallback(() => {
    if (!collectAddress) return;
    void runCollect(
      () =>
        writeContract(config, {
          address: collectAddress,
          abi: vaultAccountAbi,
          functionName: 'collect',
          chainId: chain.id,
        }),
      { title: tx2('collect.title'), note: tx2('collect.note') },
    );
  }, [collectAddress, runCollect, config, tx2]);
  useEffect(() => {
    if (!collectAddress || collecting) return;
    const key = `collect:${collectAddress}:${collectAmount}`;
    if (asked.current.has(key)) return;
    asked.current.add(key);
    collect();
  }, [collectAddress, collectAmount, collecting, collect]);

  const activeSide: Side = account && account.equity > 0n ? side : 'deposit';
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

  const submit = async () => {
    if (!factory) return;
    if (activeSide === 'deposit') {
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
            abi: vaultAccountFactoryAbi,
            functionName: 'deposit',
            args: [target, value],
            chainId: chain.id,
          }),
        { title: tx2('hlDeposit.title'), note: tx2('hlDeposit.note') },
      );
      if (sent) {
        setAmount('');
        if (account) setDepositedAt(equity);
      }
    } else if (account) {
      const all = value >= account.equity;
      const sent = await tx.run(
        () =>
          writeContract(config, {
            address: account.address,
            abi: vaultAccountAbi,
            functionName: 'withdraw',
            args: [target, all ? 0n : value],
            chainId: chain.id,
          }),
        { title: tx2('hlWithdraw.title'), note: tx2('hlWithdraw.note') },
      );
      if (sent) setAmount('');
    }
  };

  return (
    <Card title={t('title')}>
      {investAddress ? (
        <div className={styles.option}>
          <span>{t('investPending', { amount: formatUsd(account?.onCore ?? 0n) })}</span>
          <Button
            fullwidth
            loading={investing}
            onClick={invest}
          >
            {t('investPendingButton')}
          </Button>
        </div>
      ) : null}
      <div className={styles.option}>
        <div className={styles.optionHead}>
          <h3>
            {t('wrapperTitle')}
            <InfoTip label={t('howItWorks')}>
              <strong>{t('howTitle')}</strong>
              <span className={styles.tipLine}>{t('how1')}</span>
              <span className={styles.tipLine}>{t('how2', { days: lockDays })}</span>
              <span className={styles.tipLine}>{t('how3')}</span>
              <span className={styles.tipLine}>{t('how4', { fee: formatBps(feeBps) })}</span>
            </InfoTip>
          </h3>
          <span className={styles.fee}>{t('fee', { fee: formatBps(feeBps) })}</span>
        </div>

        {account ? (
          <dl className={styles.facts}>
            <div>
              <dt>{t('yourDeposit')}</dt>
              <dd>{formatUsd(account.equity)}</dd>
            </div>
            <div>
              <dt>{t('unlocks')}</dt>
              <dd>{lockLeft > 0 ? t('in', { time: formatDuration(lockLeft) }) : t('unlocked')}</dd>
            </div>
            {account.onCore + account.claimable > 0n ? (
              <div>
                <dt>{t('onTheWay')}</dt>
                <dd>{formatUsd(account.onCore + account.claimable)}</dd>
              </div>
            ) : null}
          </dl>
        ) : null}
        {collectAddress ? (
          <>
            <p className={styles.muted}>{t('collectNote')}</p>
            <Button
              fullwidth
              loading={collecting}
              onClick={collect}
            >
              {t('collect', { amount: formatUsd(collectAmount) })}
            </Button>
            {collectTx.error ? <p className={styles.error}>{collectTx.error}</p> : null}
          </>
        ) : null}
        {claimAddress ? (
          <>
            <Button
              fullwidth
              loading={claiming}
              onClick={claim}
            >
              {t('claim', { amount: formatUsd(claimable) })}
            </Button>
            {claimTx.error ? <p className={styles.error}>{claimTx.error}</p> : null}
          </>
        ) : null}

        {!user ? (
          <ConnectButton />
        ) : paused ? (
          <p className={styles.muted}>{t('paused')}</p>
        ) : (
          <>
            {account && account.equity > 0n ? (
              <Tabs
                label={t('side')}
                value={activeSide}
                onChange={(next) => {
                  setSide(next);
                  setAmount('');
                }}
                options={[
                  { value: 'deposit', label: t('deposit') },
                  { value: 'withdraw', label: t('withdraw') },
                ]}
              />
            ) : null}
            <Input
              id="vault-account-amount"
              type="number"
              min="0"
              step="any"
              placeholder="0.00"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              suffix={
                <>
                  <button
                    type="button"
                    className={styles.max}
                    onClick={() => setAmount(formatUnits(max, USDC_DECIMALS))}
                  >
                    {t('max')}
                  </button>
                  USDC
                </>
              }
              hint={
                activeSide === 'deposit'
                  ? t('balance', { amount: formatUsd(usdcBalance) })
                  : t('available', { amount: formatUsd(account?.equity ?? 0n) })
              }
            />
            <AmountSlider
              value={amount}
              onChange={setAmount}
              max={max}
              decimals={USDC_DECIMALS}
              precision={2}
              label={t('amountSlider')}
              maxLabel={t('max')}
            />
            {activeSide === 'deposit' ? <UsdcShortfall amount={value} /> : null}
            {leavesTooLittle || wholeWhileTrading ? (
              <p className={styles.error}>
                {wholeWhileTrading
                  ? t('wholeWhileTrading', { most: formatUsd(most) })
                  : vaultFlat
                    ? t('leavesTooLittleFlat', { most: formatUsd(most) })
                    : t('leavesTooLittle', { most: formatUsd(most) })}
              </p>
            ) : laterTooSmall ? (
              <p className={styles.error}>{t('depositMinimum')}</p>
            ) : value > max ? (
              <p className={styles.error}>{t('tooMuch')}</p>
            ) : value > 0n ? (
              <p className={styles.quote}>
                {activeSide === 'deposit'
                  ? tooSmall
                    ? t('firstMinimum')
                    : t('quoteDeposit', {
                        amount: formatUsd(value - fee - (first ? 1_000_000n : 0n)),
                        fee: formatUsd(fee),
                      })
                  : lockLeft > 0
                    ? t('quoteLocked', { time: formatDuration(lockLeft) })
                    : t('quoteWithdraw')}
              </p>
            ) : null}
            <Button
              fullwidth
              disabled={
                value === 0n ||
                value > max ||
                tooSmall ||
                laterTooSmall ||
                leavesTooLittle ||
                wholeWhileTrading ||
                (activeSide === 'withdraw' && lockLeft > 0) ||
                !factory
              }
              loading={tx.pending}
              onClick={submit}
            >
              {activeSide === 'deposit' ? (value > allowance ? t('approveAndDeposit') : t('deposit')) : t('withdraw')}
            </Button>
            {!factory ? <p className={styles.muted}>{t('notDeployed')}</p> : null}
            {tx.error ? <p className={styles.error}>{tx.error}</p> : null}
          </>
        )}
      </div>

      <div className={styles.divider} />

      <div className={styles.option}>
        <div className={styles.optionHead}>
          <h3>{t('directTitle')}</h3>
          <span className={styles.fee}>{t('noFee')}</span>
        </div>
        <p>{t('directNote', { days: lockDays })}</p>
        <a
          href={`${hyperliquidAppUrl}/vaults/${target}`}
          target="_blank"
          rel="noreferrer"
          className={buttonClass({ theme: 'secondary', fullwidth: true })}
        >
          {t('directAction')}
        </a>
      </div>
    </Card>
  );
};

export default WrapperPanel;
