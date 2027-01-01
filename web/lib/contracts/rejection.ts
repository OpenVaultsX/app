import { BaseError, UserRejectedRequestError } from 'viem';

/** What wallets that answer without the EIP-1193 code write instead. */
const REFUSAL_TEXT = /reject|denied|cancel/i;

const hasRefusalCode = (error: unknown) =>
  error instanceof UserRejectedRequestError || (error as { code?: unknown } | null)?.code === 4001;

/** The user turned the request down in the wallet (EIP-1193 4001), as opposed to the wallet or the chain failing. */
export function isUserRejection(cause: unknown): boolean {
  if (cause instanceof BaseError ? cause.walk(hasRefusalCode) : hasRefusalCode(cause)) return true;
  return REFUSAL_TEXT.test(cause instanceof Error ? cause.message : String(cause ?? ''));
}
