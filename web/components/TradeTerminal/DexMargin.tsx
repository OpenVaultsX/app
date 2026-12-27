'use client';

import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ExchangeClient } from '@nktkas/hyperliquid';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { isTermsDeclined, useTermsAcceptance } from '@/lib/hooks/useTermsAcceptance';
import type { TraderKey } from '@/lib/hooks/useTraderKey';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import { getInfoClient } from '@/lib/hyperliquid/clients';
import {
  agentMoveParams,
  contractMoveArgs,
  dexApiName,
  normalizeUsdcAmount,
  usdcToken,
  usdcUnits,
} from '@/lib/terminal/dexMargin';
import type { Market } from '@/lib/types/market';
import { formatUsdValue } from '@/lib/utils/format';

import styles from './TradeTerminal.module.scss';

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
  const actions = useVaultActions(vault);
  const { requireAccepted } = useTermsAcceptance();
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dexName = dexApiName(market) ?? '';
  const label = market.dex ?? dexName;
  // USDC's token id ("USDC:0x…") as sendAsset names it, from spotMeta: differs between mainnet and testnet.
  const token = useQuery({
    queryKey: ['spot-meta-usdc-token'],
    enabled: !strict && canMove,
    staleTime: Infinity,
    queryFn: async () => usdcToken((await getInfoClient().spotMeta()).tokens),
  });

  const hasRoute = strict ? Boolean(traderKey) : Boolean(exchange);

  const move = (toDex: boolean) => async () => {
    const normalized = normalizeUsdcAmount(amount);
    const units = usdcUnits(normalized);
    if (normalized === null || units === null) {
      setError(t('badAmount'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (strict) {
        const args = contractMoveArgs(market, units, toDex);
        if (traderKey?.active) await traderKey.send('moveDexUsdc', args);
        else {
          await requireAccepted();
          if (!(await actions.moveDexUsdc(...args))) throw new Error(actions.lastError() ?? t('badAmount'));
        }
      } else {
        if (!exchange) throw new Error(t('noKey'));
        if (!token.data) throw new Error(t('noToken'));
        await requireAccepted();
        await exchange.agentSendAsset(
          agentMoveParams({ vault, dex: dexName, toDex, amount: normalized, token: token.data }),
        );
      }
      setAmount('');
      await onMoved();
    } catch (e) {
      if (!isTermsDeclined(e)) setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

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
        hasRoute ? (
          <>
            <div className={styles.dexRow}>
              <input
                className={styles.dexInput}
                inputMode="decimal"
                placeholder={t('amount')}
                aria-label={t('amount')}
                value={amount}
                disabled={busy}
                onChange={(event) => setAmount(event.target.value)}
              />
              <button
                type="button"
                disabled={busy}
                onClick={move(true)}
              >
                {busy ? t('moving') : t('toDex', { dex: label })}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={move(false)}
              >
                {t('back')}
              </button>
            </div>
            <p className={styles.dexHint}>{t('hint')}</p>
          </>
        ) : (
          <p className={styles.dexHint}>{t('noKey')}</p>
        )
      ) : null}
      {error ? <p className={styles.dexError}>{error}</p> : null}
    </div>
  );
};

export default DexMargin;
