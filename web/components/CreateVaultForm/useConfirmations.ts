import { zeroAddress } from 'viem';
import { useAccount, useReadContract } from 'wagmi';

import { chain, deployment, isLocal, usdcAddress } from '@/lib/config/network';
import { TERMS_VERSION } from '@/lib/config/terms';
import { erc20Abi } from '@/lib/contracts';
import { creationGas, parseUnitsSafe } from '@/lib/create/formMath';
import { useBigBlocks } from '@/lib/hooks/useBigBlocks';
import { loadAcceptance } from '@/lib/terms/acceptance';
import { TradingMode, type CreateDraft } from '@/lib/types/vault';
import { setupSteps } from '@/lib/vaults/setupSteps';

/** What the wallet confirms on the way to a new vault, in order (keys of lib/vaults/setupSteps). */
export const CONFIRMATIONS = ['terms', 'approve', 'bigBlocks', 'create', 'activate'] as const;
export type Confirmation = (typeof CONFIRMATIONS)[number];

const isConfirmation = (key: string): key is Confirmation => (CONFIRMATIONS as readonly string[]).includes(key);

/** Whether a creation needs a big block: only a Public vault lists markets, and the devnet's blocks hold any list. */
export const needsBigBlock = (draft: Pick<CreateDraft, 'mode' | 'markets'> & { referralCode?: string }) =>
  draft.mode === TradingMode.Strict && !isLocal && creationGas(draft.markets, Boolean(draft.referralCode)).bigBlock;

/**
 * The confirmations the connected wallet will be asked for: without the ones it has given before (the Terms it signed
 * in this browser, an allowance that covers the deposit after a creation that did not go through, big blocks it is
 * already on). With no wallet connected, all of them.
 */
export function useConfirmations(draft: CreateDraft): Confirmation[] {
  const { address } = useAccount();
  const seed = parseUnitsSafe(draft.seedUsdc);
  const allowance = useReadContract({
    address: usdcAddress,
    abi: erc20Abi,
    functionName: 'allowance',
    args: [address ?? zeroAddress, deployment?.factory ?? zeroAddress],
    chainId: chain.id,
    query: { enabled: Boolean(address && deployment?.factory) },
  });
  const bigBlock = needsBigBlock(draft);
  const bigBlocks = useBigBlocks(bigBlock ? address : undefined);

  return setupSteps({
    strict: draft.mode === TradingMode.Strict,
    created: false,
    termsSigned: address !== undefined && loadAcceptance(address, TERMS_VERSION) !== null,
    approved: address !== undefined && allowance.data !== undefined && allowance.data >= seed,
    bigBlock,
    bigBlocksOn: bigBlocks.data,
  }).flatMap(({ key, wallet, done }) => (wallet && !done && isConfirmation(key) ? [key] : []));
}
