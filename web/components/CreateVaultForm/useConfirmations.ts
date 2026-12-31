import { zeroAddress } from 'viem';
import { useAccount, useReadContract } from 'wagmi';

import { chain, deployment, isLocal, usdcAddress } from '@/lib/config/network';
import { TERMS_VERSION } from '@/lib/config/terms';
import { erc20Abi } from '@/lib/contracts';
import { splitMarkets, type DraftPlan } from '@/lib/create/draftPlan';
import { creationGas, parseUnitsSafe } from '@/lib/create/formMath';
import { useBigBlocks } from '@/lib/hooks/useBigBlocks';
import { loadAcceptance } from '@/lib/terms/acceptance';
import { TradingMode, type CreateDraft } from '@/lib/types/vault';
import { setupSteps } from '@/lib/vaults/setupSteps';

/** What the wallet confirms on the way to a new vault, in order (keys of lib/vaults/setupSteps). */
export const CONFIRMATIONS = ['terms', 'approve', 'bigBlocks', 'create', 'markets', 'start', 'activate'] as const;
export type Confirmation = (typeof CONFIRMATIONS)[number];

/** A line of the list: a confirmation, or one batch of the draft (`batch` its place, `count` its markets). */
export type ConfirmationLine = { step: Confirmation; batch: number; count: number };

/** The lines the list shows: each confirmation, the draft's batches one line each. */
export const confirmationLines = (
  steps: readonly Confirmation[],
  batches: readonly number[] = [],
): ConfirmationLine[] =>
  steps.flatMap((step): ConfirmationLine[] =>
    step === 'markets' ? batches.map((count, batch) => ({ step, batch, count })) : [{ step, batch: -1, count: 0 }],
  );

/** How many lines come before `step` (the first line of it). */
export const linesBefore = (
  steps: readonly Confirmation[],
  batches: readonly number[] | undefined,
  step: Confirmation,
) => confirmationLines(steps, batches).findIndex((line) => line.step === step);

const isConfirmation = (key: string): key is Confirmation => (CONFIRMATIONS as readonly string[]).includes(key);

type ListDraft = Pick<CreateDraft, 'mode' | 'markets'> & { referralCode?: string };

/** How a public vault's list is set up (lib/create/draftPlan): the creation's part and the draft's batches. Null for an
 *  API vault, which lists no markets. */
export const planOf = (draft: ListDraft): DraftPlan | null =>
  draft.mode === TradingMode.Strict ? splitMarkets(draft.markets, Boolean(draft.referralCode)) : null;

/** Whether a creation needs a big block: only a Public vault lists markets, and the devnet's blocks hold any list. The
 *  creation takes only the part of the list that fits a small block, so a vault of today's factory never does. */
export const needsBigBlock = (draft: ListDraft) =>
  draft.mode === TradingMode.Strict &&
  !isLocal &&
  creationGas(planOf(draft)?.create ?? draft.markets, Boolean(draft.referralCode)).bigBlock;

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
