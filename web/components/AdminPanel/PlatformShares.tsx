'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { useReadContracts } from 'wagmi';
import type { Address } from 'viem';

import { AGENT_WITHDRAW_MARKETS } from '@/lib/config/constants';
import { chain, deployment } from '@/lib/config/network';
import { feeRouterAbi, openVaultAbi } from '@/lib/contracts';
import { vaultConstants } from '@/lib/contracts/generated/constants';
import { writeContract } from '@/lib/contracts/write';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { useMarkets } from '@/lib/hooks/useMarkets';
import { useTx } from '@/lib/hooks/useTx';
import { useVaultList } from '@/lib/hooks/useVaults';
import { formatShares, formatUsd } from '@/lib/utils/format';
import { sharesValue } from '@/lib/vaults/math';
import { closeMarketsFor } from '@/lib/vaults/quotes';
import Button from '@/ui/Button/Button';
import Confirm from '@/ui/Confirm/Confirm';
import { useConfig } from 'wagmi';

import styles from './AdminPanel.module.scss';

/** One vault's platform shares with a redeem button (FeeRouter owner only). */
const Row: React.FC<{ vault: Address; name: string; shares: bigint; price: bigint | null; canRedeem: boolean }> = ({
  vault,
  name,
  shares,
  price,
  canRedeem,
}) => {
  const t = useTranslations('Admin');
  const config = useConfig();
  const tx = useTx();
  const router = deployment?.feeRouter;
  const value = price !== null ? sharesValue(shares, price) : null;
  // An API vault's redemption lists the perps to close (the largest, sorted, at most the contract's cap); a public
  // vault closes its own markets and ignores the list.
  const core = useCoreAccount(vault);
  const marketList = useMarkets();
  const markets = closeMarketsFor(core.data, marketList.data ?? [], AGENT_WITHDRAW_MARKETS).markets;
  return (
    <div className={styles.shareRow}>
      <span>{name}</span>
      <span className={styles.mono}>{formatShares(shares)}</span>
      <span className={styles.mono}>{value !== null ? formatUsd(value) : '—'}</span>
      {canRedeem && router ? (
        <Confirm
          title={t('redeemTitle', { name })}
          points={t.raw('redeemPoints') as string[]}
          confirmLabel={t('redeem')}
          cancelLabel={t('cancel')}
          onConfirm={() =>
            void tx.run(
              () =>
                writeContract(config, {
                  address: router,
                  abi: feeRouterAbi,
                  functionName: 'redeemVaultShares',
                  // The platform's shares go at the widest band the contract takes: a treasury redemption waits for no one.
                  args: [vault, shares, 0n, Number(vaultConstants.MAX_WITHDRAW_SLIPPAGE_BPS), markets],
                  chainId: chain.id,
                }),
              { title: t('redeemTitle', { name }) },
            )
          }
          trigger={(open) => (
            <Button
              size="small"
              theme="secondary"
              loading={tx.pending}
              onClick={open}
            >
              {t('redeem')}
            </Button>
          )}
        />
      ) : (
        <span />
      )}
      {tx.error ? <span className={styles.rowError}>{tx.error}</span> : null}
    </div>
  );
};

/** The platform's performance-fee shares in every vault, their value, and redeeming them. */
const PlatformShares: React.FC<{ isOwner: boolean }> = ({ isOwner }) => {
  const t = useTranslations('Admin');
  const { vaults } = useVaultList();
  const router = deployment?.feeRouter;
  const balances = useReadContracts({
    contracts: vaults.map(
      (vault) =>
        ({
          address: vault.address,
          abi: openVaultAbi,
          functionName: 'balanceOf',
          args: [router as Address],
        }) as const,
    ),
    query: { enabled: Boolean(router) && vaults.length > 0, refetchInterval: 15_000 },
  });
  const rows = vaults
    .map((vault, i) => ({ vault, shares: (balances.data?.[i]?.result as bigint | undefined) ?? 0n }))
    .filter((row) => row.shares > 0n);
  const total = rows.reduce(
    (sum, row) => sum + (row.vault.sharePrice !== null ? sharesValue(row.shares, row.vault.sharePrice) : 0n),
    0n,
  );

  return (
    <div className={styles.shares}>
      <p className={styles.note}>{t('sharesNote')}</p>
      {rows.length === 0 ? (
        <p className={styles.note}>{t('sharesNone')}</p>
      ) : (
        <>
          {rows.map((row) => (
            <Row
              key={row.vault.address}
              vault={row.vault.address}
              name={row.vault.name}
              shares={row.shares}
              price={row.vault.sharePrice}
              canRedeem={isOwner}
            />
          ))}
          <div className={styles.shareTotal}>
            {t('sharesTotal')} <strong>{formatUsd(total)}</strong>
          </div>
        </>
      )}
    </div>
  );
};

export default PlatformShares;
