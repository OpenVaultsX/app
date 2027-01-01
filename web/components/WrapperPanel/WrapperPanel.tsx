'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { formatUnits, type Address } from 'viem';

import ConnectButton from '@/components/ConnectButton/ConnectButton';
import UsdcShortfall from '@/components/FundWallet/UsdcShortfall';
import { hyperliquidAppUrl } from '@/lib/config/network';
import type { DepositVerdict } from '@/lib/math/deposits';
import { formatBps, formatDuration, formatUsd, USDC_DECIMALS } from '@/lib/utils/format';
import AmountSlider from '@/ui/AmountSlider/AmountSlider';
import Button, { buttonClass } from '@/ui/Button/Button';
import Card from '@/ui/Card/Card';
import InfoTip from '@/ui/InfoTip/InfoTip';
import Input from '@/ui/Input/Input';
import Tabs from '@/ui/Tabs/Tabs';

import styles from './WrapperPanel.module.scss';
import { useWrapperPanel } from './useWrapperPanel';

type Props = {
  target: Address;
  lockDays: number;
  /** Whether the vault takes a deposit (`lib/math/deposits`, from the page's fresh vaultDetails): no deposit control
   *  unless `open`; `unknown` waits for the flags. Withdrawals and the way back to the wallet always stay. */
  deposits: DepositVerdict;
};

/**
 * Two ways into a native Hyperliquid vault: through the visitor's own account contract, straight from HyperEVM USDC
 * (platform fee), or from their Hyperliquid account on app.hyperliquid.xyz (no fee).
 */
const WrapperPanel: React.FC<Props> = ({ target, lockDays, deposits }) => {
  const t = useTranslations('WrapperPanel');
  const vm = useWrapperPanel({ target, deposits });

  return (
    <Card title={t('title')}>
      {vm.investAddress ? (
        <div className={styles.option}>
          <span>{t('investPending', { amount: formatUsd(vm.account?.onCore ?? 0n) })}</span>
          <Button
            fullwidth
            loading={vm.investing}
            onClick={vm.invest}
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
              <span className={styles.tipLine}>{t('how4', { fee: formatBps(vm.feeBps) })}</span>
            </InfoTip>
          </h3>
          <span className={styles.fee}>{t('fee', { fee: formatBps(vm.feeBps) })}</span>
        </div>

        {vm.account ? (
          <dl className={styles.facts}>
            <div>
              <dt>{t('yourDeposit')}</dt>
              <dd>{formatUsd(vm.account.equity)}</dd>
            </div>
            <div>
              <dt>{t('unlocks')}</dt>
              <dd>{vm.lockLeft > 0 ? t('in', { time: formatDuration(vm.lockLeft) }) : t('unlocked')}</dd>
            </div>
            {vm.account.onCore + vm.account.claimable > 0n ? (
              <div>
                <dt>{t('onTheWay')}</dt>
                <dd>{formatUsd(vm.account.onCore + vm.account.claimable)}</dd>
              </div>
            ) : null}
          </dl>
        ) : null}
        {vm.collectAddress ? (
          <div
            className={styles.free}
            role="status"
          >
            <h4>{t('freeTitle', { amount: formatUsd(vm.collectAmount) })}</h4>
            <p>{vm.withdrew ? t('collectNote') : vm.open ? t('freeNote') : t('freeRefused')}</p>
            <Button
              fullwidth
              loading={vm.collecting}
              onClick={vm.collect}
            >
              {t('freeAction')}
            </Button>
            <p>{t('freeSteps')}</p>
            {vm.collectError ? <p className={styles.error}>{vm.collectError}</p> : null}
          </div>
        ) : null}
        {vm.claimAddress ? (
          <>
            <Button
              fullwidth
              loading={vm.claiming}
              onClick={vm.claim}
            >
              {t('claim', { amount: formatUsd(vm.claimable) })}
            </Button>
            {vm.claimError ? <p className={styles.error}>{vm.claimError}</p> : null}
          </>
        ) : null}

        {!vm.user ? (
          <ConnectButton />
        ) : vm.paused ? (
          <p className={styles.muted}>{t('paused')}</p>
        ) : !vm.open && !(vm.account && vm.account.equity > 0n) ? (
          deposits.state === 'unknown' ? (
            <p className={styles.muted}>{t('checking')}</p>
          ) : (
            <p
              className={styles.refused}
              title={vm.depositReason}
            >
              {t('refused')}
              <span className={styles.muted}> {t('refusedNote')}</span>
            </p>
          )
        ) : (
          <>
            {!vm.open ? (
              <p
                className={styles.refused}
                title={vm.depositReason}
              >
                {deposits.state === 'unknown' ? t('checking') : t('refused')}
              </p>
            ) : null}
            {vm.open && vm.account && vm.account.equity > 0n ? (
              <Tabs
                label={t('side')}
                value={vm.activeSide}
                onChange={vm.chooseSide}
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
              value={vm.amount}
              onChange={(event) => vm.setAmount(event.target.value)}
              suffix={
                <>
                  <button
                    type="button"
                    className={styles.max}
                    onClick={() => vm.setAmount(formatUnits(vm.max, USDC_DECIMALS))}
                  >
                    {t('max')}
                  </button>
                  USDC
                </>
              }
              hint={
                vm.activeSide === 'deposit'
                  ? t('balance', { amount: formatUsd(vm.usdcBalance) })
                  : t('available', { amount: formatUsd(vm.account?.equity ?? 0n) })
              }
            />
            <AmountSlider
              value={vm.amount}
              onChange={vm.setAmount}
              max={vm.max}
              decimals={USDC_DECIMALS}
              precision={2}
              label={t('amountSlider')}
              maxLabel={t('max')}
            />
            {vm.activeSide === 'deposit' ? <UsdcShortfall amount={vm.value} /> : null}
            {vm.leavesTooLittle || vm.wholeWhileTrading ? (
              <p className={styles.error}>
                {vm.wholeWhileTrading
                  ? t('wholeWhileTrading', { most: formatUsd(vm.most) })
                  : vm.vaultFlat
                    ? t('leavesTooLittleFlat', { most: formatUsd(vm.most) })
                    : t('leavesTooLittle', { most: formatUsd(vm.most) })}
              </p>
            ) : vm.laterTooSmall ? (
              <p className={styles.error}>{t('depositMinimum')}</p>
            ) : vm.value > vm.max ? (
              <p className={styles.error}>{t('tooMuch')}</p>
            ) : vm.value > 0n ? (
              <p className={styles.quote}>
                {vm.activeSide === 'deposit'
                  ? vm.tooSmall
                    ? t('firstMinimum')
                    : t('quoteDeposit', {
                        amount: formatUsd(vm.value - vm.fee - (vm.first ? 1_000_000n : 0n)),
                        fee: formatUsd(vm.fee),
                      })
                  : vm.lockLeft > 0
                    ? t('quoteLocked', { time: formatDuration(vm.lockLeft) })
                    : t('quoteWithdraw')}
              </p>
            ) : null}
            <Button
              fullwidth
              disabled={!vm.canSubmit}
              loading={vm.submitting}
              onClick={vm.submit}
            >
              {vm.activeSide === 'deposit'
                ? vm.value > vm.allowance
                  ? t('approveAndDeposit')
                  : t('deposit')
                : t('withdraw')}
            </Button>
            {!vm.factory ? <p className={styles.muted}>{t('notDeployed')}</p> : null}
            {vm.gateError ? <p className={styles.error}>{vm.gateError}</p> : null}
            {vm.error ? <p className={styles.error}>{vm.error}</p> : null}
          </>
        )}
      </div>

      <div className={styles.divider} />

      <div className={styles.option}>
        <div className={styles.optionHead}>
          <h3>{t('directTitle')}</h3>
          <span className={styles.fee}>{t('noFee')}</span>
        </div>
        {vm.open ? (
          <>
            <p>{t('directNote', { days: lockDays })}</p>
            <a
              href={`${hyperliquidAppUrl}/vaults/${target}`}
              target="_blank"
              rel="noreferrer"
              className={buttonClass({ theme: 'secondary', fullwidth: true })}
            >
              {t('directAction')}
            </a>
          </>
        ) : deposits.state === 'unknown' ? (
          <p className={styles.muted}>{t('checking')}</p>
        ) : (
          <p
            className={styles.refused}
            title={vm.depositReason}
          >
            {t('refused')}
          </p>
        )}
      </div>
    </Card>
  );
};

export default WrapperPanel;
