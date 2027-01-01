import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useAccount, useConfig } from 'wagmi';

import { useRouter } from '@/i18n/routing';
import { deployment } from '@/lib/config/network';
import { createFlow, type CreateFlow, type CreateText } from '@/lib/create/createFlow';
import { SMALL_BLOCK_PERPS } from '@/lib/create/formMath';
import { useTermsAcceptance } from '@/lib/hooks/useTermsAcceptance';
import { useTx } from '@/lib/hooks/useTx';

/**
 * The create screen's hold on the creation (lib/create/createFlow): one flow per screen, fed this render's wallet,
 * fees, transaction runner, Terms gate and words, its state rendered as it changes. Everything the creation does is
 * in the flow.
 */
export function useCreateVault({
  creationFee,
  minCoreGas,
  onCreated,
}: {
  creationFee: bigint | undefined;
  minCoreGas: bigint | undefined;
  /** A vault of this name is there. */
  onCreated: (name: string) => void;
}) {
  const t = useTranslations('CreateVault');
  const tt = useTranslations('Tx');
  const router = useRouter();
  const config = useConfig();
  const queryClient = useQueryClient();
  const { address } = useAccount();
  const tx = useTx();
  const { ensureAccepted } = useTermsAcceptance();

  const text: CreateText = {
    switched: (address) => t('making.switched', { address }),
    noCoreAccount: () => t('bigBlocks.noAccount', { max: SMALL_BLOCK_PERPS }),
    bigBlocksRefused: () => t('bigBlocks.refused', { max: SMALL_BLOCK_PERPS }),
    bigBlocksSlow: () => t('bigBlocks.slow'),
    bigBlocksFailed: (reason) => t('bigBlocks.failed', { reason }),
    lost: () => t('making.lost'),
    reverted: () => tt('reverted'),
    failed: () => tt('failed'),
  };
  // What the flow reads at the moment it needs it: always this render's.
  const now = useRef({ address, creationFee, minCoreGas, onCreated, tx, text, ensureAccepted, router });
  now.current = { address, creationFee, minCoreGas, onCreated, tx, text, ensureAccepted, router };

  const [flow] = useState<CreateFlow>(() =>
    createFlow({
      config,
      factory: deployment?.factory,
      wallet: () => now.current.address,
      fees: () => ({ creationFee: now.current.creationFee, minCoreGas: now.current.minCoreGas }),
      get tx() {
        return now.current.tx;
      },
      get text() {
        return now.current.text;
      },
      ensureAccepted: () => now.current.ensureAccepted(),
      invalidate: (queryKey) => queryClient.invalidateQueries({ queryKey }),
      navigate: (path) => now.current.router.push(path),
      onCreated: (name) => now.current.onCreated(name),
    }),
  );

  // Only while this screen is there does the flow ask the wallet for anything.
  useEffect(() => {
    flow.attach();
    return () => flow.detach();
  }, [flow]);

  const making = useSyncExternalStore(flow.subscribe, flow.state, flow.state);

  // What this wallet was asked for before the page was reloaded or left.
  useEffect(() => flow.connected(address), [flow, address]);

  const { create, resume, activate, leave, dismiss, startOver } = flow;
  return { making, create, resume, activate, leave, dismiss, startOver };
}
