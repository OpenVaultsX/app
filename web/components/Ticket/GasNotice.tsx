'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { parseEther, type Address } from 'viem';

import { isLocal } from '@/lib/config/network';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import { NUMBER_LOCALE } from '@/lib/utils/format';
import { GAS_TOPUP_HYPE, gasHypeOf, gasNeedsTopUp, gasState } from '@/lib/vaults/leader';
import Button from '@/ui/Button/Button';

import styles from './Ticket.module.scss';

const hypeFormat = new Intl.NumberFormat(NUMBER_LOCALE, { maximumFractionDigits: 4 });

/**
 * A withdrawal's USDC comes back from HyperCore in a transfer the vault's account pays for in HYPE (knowledge W10).
 * When that HYPE is short, say so where the withdrawal is made and offer the top-up: `fundCoreGas` takes anyone's
 * HYPE. Reads the account the ticket already reads (useCoreAccount: one cache entry per vault). Nothing on the
 * devnet, whose simulator keeps no gas balance.
 */
const GasNotice: React.FC<{ vault: Address }> = ({ vault }) => {
  const t = useTranslations('Ticket');
  const core = useCoreAccount(vault);
  const actions = useVaultActions(vault);
  const gas = gasState(isLocal ? null : gasHypeOf(core.data?.spot));
  if (!gasNeedsTopUp(gas)) return null;
  return (
    <div
      className={styles.gas}
      role="status"
    >
      <span>
        {gas.level === 'empty'
          ? t('gas.empty')
          : t('gas.low', { hype: hypeFormat.format(gas.hype ?? 0), count: gas.transfers ?? 0 })}
      </span>
      <Button
        size="small"
        theme="secondary"
        loading={actions.pending}
        onClick={() => void actions.fundCoreGas(parseEther(String(GAS_TOPUP_HYPE)))}
      >
        {t('gas.add', { amount: hypeFormat.format(GAS_TOPUP_HYPE) })}
      </Button>
      {actions.error ? <span className={styles.err}>{actions.error}</span> : null}
    </div>
  );
};

export default GasNotice;
