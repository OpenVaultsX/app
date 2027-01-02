'use client';

import React from 'react';
import type { ExchangeClient } from '@nktkas/hyperliquid';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { useQueueOwed } from '@/lib/hooks/useQueueOwed';
import type { TraderKey } from '@/lib/hooks/useTraderKey';
import type { Market } from '@/lib/types/market';
import { formatUsdValue } from '@/lib/utils/format';

import styles from './TradeTerminal.module.scss';
import { useDexMargin } from './useDexMargin';

type Balance = { value: number; free: number };

type Props = {
  vault: Address;
  /** The selected HIP-3 market (its coin is "dex:COIN"). */
  market: Market;
  /** Public (Strict) vault: the move is a contract call (OpenVault.moveDexUsdc), by the trading key or the wallet. */
  strict: boolean;
  /** Leader with a usable route; otherwise only the balances show. */
  canMove: boolean;
  /** Public vault: the browser's trading key (sends without a wallet prompt while active). */
  traderKey?: TraderKey;
  /** API vault: the exchange client signed by the vault's API key; null when this browser has no key. */
  exchange?: ExchangeClient | null;
  /** The HIP-3 dex's margin as the account view has it; undefined while it is not read. */
  dex: Balance | undefined;
  /** The main perp dex's margin. */
  main: Balance | undefined;
  /** After a move landed: re-reads the account. */
  onMoved: () => Promise<unknown>;
};

/**
 * HIP-3 market: the dex keeps its own USDC, so margin is moved there from the main perp dex (and back). Public vaults
 * move through the contract (moveDexUsdc; the trading key while active, else the wallet). API vaults sign
 * `agentSendAsset` with the vault's API key in this browser (knowledge A4): the only transfer an API wallet may make,
 * inside its own account. Nothing is signed on a server.
 */
const DexMargin: React.FC<Props> = ({ vault, market, strict, canMove, traderKey, exchange, dex, main, onMoved }) => {
  const t = useTranslations('DexMargin');
  const vm = useDexMargin({ vault, market, strict, canMove, traderKey, exchange, onMoved });
  const { label, busy } = vm;
  const queueOwed = useQueueOwed(vault, strict && canMove);

  return (
    <div className={styles.dexMargin}>
      <p className={styles.dexLine}>
        {dex
          ? t('line', {
              dex: label,
              value: formatUsdValue(dex.value),
              free: formatUsdValue(dex.free),
              main: main ? formatUsdValue(main.free) : '—',
            })
          : t('unknownDex', { dex: label, main: main ? formatUsdValue(main.free) : '—' })}
      </p>
      {canMove ? (
        vm.hasRoute ? (
          <>
            <div className={styles.dexRow}>
              <input
                className={styles.dexInput}
                inputMode="decimal"
                placeholder={t('amount')}
                aria-label={t('amount')}
                value={vm.amount}
                disabled={busy}
                onChange={(event) => vm.setAmount(event.target.value)}
              />
              <button
                type="button"
                disabled={busy}
                onClick={vm.toDex}
              >
                {busy ? t('moving') : t('toDex', { dex: label })}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={vm.back}
              >
                {t('back')}
              </button>
            </div>
            <p className={styles.dexHint}>{t('hint')}</p>
            {queueOwed ? <p className={styles.dexError}>{t('queueOwed')}</p> : null}
          </>
        ) : null
      ) : null}
      {vm.error ? <p className={styles.dexError}>{vm.error}</p> : null}
    </div>
  );
};

export default DexMargin;
