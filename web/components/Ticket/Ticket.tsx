'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { type Address } from 'viem';

import { type Side } from '@/lib/types/vault';
import { formatUsd } from '@/lib/utils/format';
import TabBar from '@/ui/TabBar/TabBar';

import DepositSide from './DepositSide';
import styles from './Ticket.module.scss';
import { useTicket } from './useTicket';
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
  const vm = useTicket(vault, initialSide);
  const { details, position, user, flow } = vm;
  // Never an empty box: until the vault's reads arrive say so, and if they fail say that (wagmi retries every 10 s).
  if (!details)
    return (
      <div className={styles.ticket}>
        <div className={styles.tbody}>
          <p
            className={vm.readError ? styles.locked : styles.tempty}
            role="status"
          >
            {vm.readError ? t('readFailed') : t('reading')}
          </p>
        </div>
      </div>
    );

  return (
    <div
      className={styles.ticket}
      id="deposit"
    >
      <TabBar
        fill
        label={t('label')}
        value={vm.side}
        options={(['deposit', 'withdraw'] as const).map((s) => ({
          value: s,
          label: (
            <>
              {t(s)}
              {s === 'withdraw' && vm.holding > 0n ? <span className={styles.num}>{formatUsd(vm.holding)}</span> : null}
            </>
          ),
        }))}
        onChange={vm.setSide}
      />
      <div
        className={styles.tbody}
        role="tabpanel"
      >
        {flow.items.length ? <WithdrawProgress flow={flow} /> : null}
        {vm.side === 'deposit' ? (
          <DepositSide
            vault={vault}
            details={details}
            position={position}
            user={user}
            price={vm.depositPrice}
          />
        ) : (
          <WithdrawSide
            vault={vault}
            details={details}
            position={position}
            user={user}
            price={vm.withdrawPrice}
            onMade={flow.startFrom}
          />
        )}
      </div>
    </div>
  );
};

export default Ticket;
