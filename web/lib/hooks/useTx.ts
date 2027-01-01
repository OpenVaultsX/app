'use client';

import { useCallback, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { BaseError, UnauthorizedProviderError, type Hash } from 'viem';
import { useConfig } from 'wagmi';
import { connect, getAccount, getBlockNumber, waitForTransactionReceipt } from 'wagmi/actions';

import { isUserRejection } from '@/lib/contracts/rejection';
import { decodeRevert, notReadyWait } from '@/lib/contracts/revert';
import { useTermsAcceptance } from '@/lib/hooks/useTermsAcceptance';
import { txFlow, txToasts } from '@/lib/txStatus';
import { formatUsd } from '@/lib/utils/format';

export type TxStatus = 'idle' | 'pending' | 'success' | 'error';

/** What the corner status says while the transaction goes through. */
export type TxLabel = { title: string; note?: string };

/** EIP-1193 4100: the site looks connected (restored from the last visit) but the wallet no longer authorizes it. */
const isUnauthorized = (cause: unknown) =>
  cause instanceof BaseError &&
  Boolean(cause.walk((e) => e instanceof UnauthorizedProviderError || (e as { code?: number }).code === 4100));

/**
 * Sends a transaction, waits for its receipt and refreshes on-chain queries.
 * `send` is any wagmi writeContract call that resolves to a hash.
 */
export function useTx() {
  const config = useConfig();
  const queryClient = useQueryClient();
  const t = useTranslations('Tx');
  const { ensureAccepted } = useTermsAcceptance();
  const [status, setStatus] = useState<TxStatus>('idle');
  const [error, setErrorState] = useState<string | null>(null);
  // The latest error also in a ref: a caller awaiting `run` reads it before React re-renders with `error`.
  const lastError = useRef<string | null>(null);
  // Whether that error was the user declining in the wallet.
  const lastDeclined = useRef(false);
  const setError = useCallback((message: string | null, declined = false) => {
    lastError.current = message;
    lastDeclined.current = declined;
    setErrorState(message);
  }, []);

  /** A custom error in plain words (never a raw selector); otherwise the error's own short message. */
  const describe = useCallback(
    (cause: unknown) => {
      const revert = decodeRevert(cause);
      if (revert) {
        const [, have, need] = revert.args as [unknown, bigint | undefined, bigint | undefined];
        if (revert.name === 'ERC20InsufficientBalance')
          return have !== undefined && need !== undefined
            ? t('errors.usdcBalance', { have: formatUsd(have), need: formatUsd(need) })
            : t('errors.usdcBalanceShort');
        if (revert.name === 'ERC20InsufficientAllowance') return t('errors.usdcAllowance');
        return t.has(`errors.${revert.name}`) ? t(`errors.${revert.name}`) : t('errors.generic', { name: revert.name });
      }
      return cause instanceof BaseError ? cause.shortMessage : cause instanceof Error ? cause.message : t('failed');
    },
    [t],
  );

  const run = useCallback(
    async (send: () => Promise<Hash>, label?: TxLabel) => {
      // Every wallet transaction the site sends passes here: no transaction before the Terms are signed. Declining
      // ends the flow quietly, as if nothing was pressed (no error, no toast).
      setError(null);
      if (!(await ensureAccepted())) {
        txFlow.cancel();
        return null;
      }
      setStatus('pending');
      setError(null);
      const toast = label ? txToasts.open({ ...label, ...txFlow.next() }) : null;
      try {
        let hash: Hash;
        try {
          hash = await send();
        } catch (cause) {
          if (!isUnauthorized(cause)) throw cause;
          // Ask the wallet to authorize the site again (its connect prompt), then send once more.
          const { connector } = getAccount(config);
          if (!connector) throw cause;
          await connect(config, { connector }).catch(() => undefined);
          hash = await send();
        }
        if (toast) txToasts.update(toast, { phase: 'pending' });
        const receipt = await waitForTransactionReceipt(config, { hash });
        if (receipt.status !== 'success') throw new Error(t('reverted'));
        if (toast) txToasts.update(toast, { phase: 'done' });
        setStatus('success');
        await queryClient.invalidateQueries();
        return receipt;
      } catch (cause) {
        setStatus('error');
        txFlow.cancel();
        // `NotReady(untilBlock)`: an earlier deposit's USDC is still reaching HyperCore (seconds, not a failure).
        // The gas estimate reverts before the wallet opens, so nothing was signed; the button is live again and
        // the line says how long to wait when the block is readable.
        const revert = decodeRevert(cause);
        let message = describe(cause);
        if (revert?.name === 'NotReady') {
          const block = await getBlockNumber(config).catch(() => null);
          const wait = block === null ? null : notReadyWait(revert, block);
          message = wait === null ? t('errors.NotReady') : t('errors.NotReadyIn', { secs: wait });
        }
        setError(
          isUnauthorized(cause)
            ? // Phantom answers 4100 for any network it does not support, custom ones included.
              t('unauthorized', { wallet: getAccount(config).connector?.name ?? t('theWallet') })
            : message,
          isUserRejection(cause),
        );
        if (toast) {
          txToasts.update(toast, {
            phase: 'error',
            error: isUserRejection(cause) ? 'rejected' : message,
          });
        }
        return null;
      }
    },
    [config, queryClient, setError, t, describe, ensureAccepted],
  );

  return {
    run,
    status,
    error,
    lastError: () => lastError.current,
    declined: () => lastDeclined.current,
    pending: status === 'pending',
  };
}
