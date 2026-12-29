import { getAccount, getPublicClient, writeContract as send } from 'wagmi/actions';

/**
 * wagmi's writeContract with 30% more gas than estimated. Calls that bridge to HyperCore run a system contract whose
 * cost the estimate understates; with the bare estimate a deposit ran out of gas at its last step. If the estimate
 * itself fails, the plain call goes through so the wallet shows the real revert reason.
 */
export const writeContract: typeof send = async (config, parameters) => {
  let gas: bigint | undefined;
  try {
    const account = parameters.account ?? getAccount(config).address;
    const client = getPublicClient(config, { chainId: parameters.chainId as number | undefined });
    gas = await client?.estimateContractGas({ ...(parameters as object), account } as never);
  } catch {
    gas = undefined;
  }
  return send(config, (gas ? { ...parameters, gas: (gas * 13n) / 10n } : parameters) as never);
};
