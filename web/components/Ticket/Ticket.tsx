'use client';

import React, { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { type Address } from 'viem';
import { useReadContract } from 'wagmi';

import { OpenVault } from '@/lib/contracts';

import { useVaultContract } from '@/lib/hooks/useVaultContract';

import { useWithdrawFlow } from '@/lib/hooks/useWithdrawFlow';

import { type Side } from '@/lib/types/vault';
import { formatUsd } from '@/lib/utils/format';

import { sharesValue } from '@/lib/vaults/math';

import TabBar from '@/ui/TabBar/TabBar';

import DepositSide from './DepositSide';

import styles from './Ticket.module.scss';
import WithdrawProgress from './WithdrawProgress';
import WithdrawSide from './WithdrawSide';

type Props = {
  vault: Address;
  initialSide?: Side;
  /** A band (bps) the withdraw side starts from: a cancelled withdrawal's "try again" elsewhere on the page. */
};

/**
 * The deposit and withdraw ticket of one of our vaults. A deposit is priced at the deposit side of quotePrices (its
 * `maxPrice` leaves DEPOSIT_PRICE_ROOM_BPS of room); a withdrawal at the leaver's side (its `minAssets` leaves
 * WITHDRAW_SLIPPAGE_BPS). After a withdrawal the page finishes it from the browser (useWithdrawFlow) and shows each
 * step; an unfinished one found later can be resumed.
 */
const Ticket: React.FC<Props> = ({ vault, initialSide = 'deposit' }) => {
  const t = useTranslations('Ticket');
  const { details, position, user, error: readError } = useVaultContract(vault);
  const [side, setSide] = useState<Side>(initialSide);
  const flow = useWithdrawFlow(vault, details?.state.nextWithdrawalId, user);
  const quotes = useReadContract({
    address: vault,
    abi: OpenVault.quotePrices,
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
      <TabBar
        fill
        label={t('label')}
        value={side}
        options={(['deposit', 'withdraw'] as const).map((s) => ({
          value: s,
          label: (
            <>
              {t(s)}
              {s === 'withdraw' && holding > 0n ? <span className={styles.num}>{formatUsd(holding)}</span> : null}
            </>
          ),
        }))}
        onChange={setSide}
      />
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

export default Ticket;
