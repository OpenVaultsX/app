'use client';

import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { getInfoClient } from '@/lib/hyperliquid/clients';
import { isTermsDeclined } from '@/lib/hooks/useTermsAcceptance';
import type { TraderKey } from '@/lib/hooks/useTraderKey';
import type { Market } from '@/lib/types/market';
import { formatCompactUsd } from '@/lib/utils/format';

import styles from './DexFunds.module.scss';

/**
 * Strict mode, HIP-3 market: a builder dex keeps its own USDC balance, so margin is moved there from the main perp
 * dex (and back) with OpenVault.moveDexUsdc, signed by the trading key. The contract keeps at most 25% of the vault
 * on one dex.
 */
const DexFunds: React.FC<{ vault: Address; market: Market; traderKey: TraderKey }> = ({ vault, market, traderKey }) => {
  const t = useTranslations('DexFunds');
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dexName = market.coin.split(':')[0];
  const dexIndex = Math.floor((market.asset - 100_000) / 10_000);
  const balance = useQuery({
    queryKey: ['dex-balance', vault, dexName],
    refetchInterval: 10_000,
    queryFn: async () => {
      const state = await getInfoClient().clearinghouseState({ user: vault, dex: dexName });
      return { value: Number(state.marginSummary.accountValue), free: Number(state.withdrawable) };
    },
  });

  const move = (toDex: boolean) => async () => {
    const usd = Math.round(Number(amount) * 1e6);
    if (!(usd > 0)) return;
    setBusy(true);
    setError(null);
    try {
      await traderKey.send('moveDexUsdc', [dexIndex, BigInt(usd), toDex]);
      setAmount('');
      await balance.refetch();
    } catch (e) {
      if (!isTermsDeclined(e)) setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.box}>
      <p className={styles.line}>
        {t('balance', {
          dex: market.dex ?? dexName,
          value: balance.data ? formatCompactUsd(balance.data.value) : '—',
          free: balance.data ? formatCompactUsd(balance.data.free) : '—',
        })}
      </p>
      <div className={styles.row}>
        <input
          className={styles.input}
          inputMode="decimal"
          placeholder={t('amount')}
          aria-label={t('amount')}
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
        />
        <button
          type="button"
          disabled={busy || !traderKey.active}
          onClick={move(true)}
        >
          {t('toDex')}
        </button>
        <button
          type="button"
          disabled={busy || !traderKey.active}
          onClick={move(false)}
        >
          {t('back')}
        </button>
      </div>
      {error ? <p className={styles.error}>{error}</p> : null}
    </div>
  );
};

export default DexFunds;
