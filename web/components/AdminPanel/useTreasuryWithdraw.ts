'use client';

import { useState } from 'react';
import { isAddress, parseEther, parseUnits, type Address } from 'viem';

import { shortAddress, USDC_DECIMALS } from '@/lib/utils/format';

import { isAmount } from './admin';

/** The recipient and amount typed for a treasury withdrawal, and the two withdrawals they make. */
export function useTreasuryWithdraw(
  onHype: (to: Address, amount: bigint) => unknown,
  onUsdc: (to: Address, amount: bigint) => unknown,
) {
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const ok = isAddress(to) && isAmount(amount);
  return {
    to,
    amount,
    ok,
    shortTo: ok ? shortAddress(to) : '',
    setTo,
    setAmount,
    withdrawHype: () => onHype(to as Address, parseEther(amount)),
    withdrawUsdc: () => onUsdc(to as Address, parseUnits(amount, USDC_DECIMALS)),
  };
}
