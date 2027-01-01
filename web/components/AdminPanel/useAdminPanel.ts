'use client';

import { useTranslations } from 'next-intl';
import { useAccount, useConfig, useReadContract } from 'wagmi';

import { chain, deployment } from '@/lib/config/network';
import { FeeRouter } from '@/lib/contracts';
import { writeContract } from '@/lib/contracts/write';
import { useTx } from '@/lib/hooks/useTx';
import { sameAddress } from '@/lib/utils/address';

import type { Send } from './admin';

/** The panel's one tx and the FeeRouter owner check the treasury and shares cards share. */
export function useAdminPanel() {
  const t = useTranslations('Admin');
  const config = useConfig();
  const tx = useTx();
  const { address: user } = useAccount();
  const factory = deployment?.factory;
  const feeRouter = deployment?.feeRouter;

  const routerOwner = useReadContract({ address: feeRouter, abi: FeeRouter.owner, functionName: 'owner' });
  const isRouterOwner = sameAddress(user, routerOwner.data);

  // One tx for the whole panel: a single pending state and error line across all sections.
  const send: Send = (address, abi, functionName, args, value) =>
    address
      ? tx.run(() => writeContract(config, { address, abi, functionName, args, value, chainId: chain.id } as never), {
          title: t.has(`tx.${functionName}`) ? t(`tx.${functionName}`) : t('tx.generic'),
          note: t('tx.note'),
        })
      : null;

  return { factory, isRouterOwner, send, pending: tx.pending, error: tx.error };
}
