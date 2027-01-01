import { zeroAddress } from 'viem';
import { useAccount, useReadContract } from 'wagmi';

import { chain, deployment, usdcAddress } from '@/lib/config/network';
import { TERMS_VERSION } from '@/lib/config/terms';
import { erc20Abi } from '@/lib/contracts';
import { isConfirmation, needsBigBlock, planOf, type Confirmation } from '@/lib/create/confirmations';
import { parseUnitsSafe } from '@/lib/create/formMath';
import { useBigBlocks } from '@/lib/hooks/useBigBlocks';
import { loadAcceptance } from '@/lib/terms/acceptance';
import { TradingMode, type CreateDraft } from '@/lib/types/vault';
import { setupSteps } from '@/lib/vaults/setupSteps';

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
    batches: planOf(draft)?.batches.length,
  }).flatMap(({ key, wallet, done }) => (wallet && !done && isConfirmation(key) ? [key] : []));
}
