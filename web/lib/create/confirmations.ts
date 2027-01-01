import { splitMarkets, type DraftPlan } from '@/lib/create/draftPlan';
import { creationGas } from '@/lib/create/formMath';
import { TradingMode, type CreateDraft } from '@/lib/types/vault';

/** What the wallet confirms on the way to a new vault, in order (keys of lib/vaults/setupSteps). */
export const CONFIRMATIONS = ['terms', 'approve', 'bigBlocks', 'create', 'markets', 'start', 'activate'] as const;
export type Confirmation = (typeof CONFIRMATIONS)[number];

/** A line of the list: a confirmation, or one batch of the draft (`batch` its place, `count` its markets). */
type ConfirmationLine = { step: Confirmation; batch: number; count: number };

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

export const isConfirmation = (key: string): key is Confirmation => (CONFIRMATIONS as readonly string[]).includes(key);

type ListDraft = Pick<CreateDraft, 'mode' | 'markets'> & { referralCode?: string };

/** How a public vault's list is set up (lib/create/draftPlan): the creation's part and the draft's batches. Null for an
 *  API vault, which lists no markets. */
export const planOf = (draft: ListDraft): DraftPlan | null =>
  draft.mode === TradingMode.Strict ? splitMarkets(draft.markets, Boolean(draft.referralCode)) : null;

/** Whether a creation needs a big block: only a Public vault lists markets. The
 *  creation takes only the part of the list that fits a small block, so a vault of today's factory never does. */
export const needsBigBlock = (draft: ListDraft) =>
  draft.mode === TradingMode.Strict &&
  creationGas(planOf(draft)?.create ?? draft.markets, Boolean(draft.referralCode)).bigBlock;
