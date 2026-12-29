import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { BaseError, parseEventLogs, parseUnits, type Address } from 'viem';
import { useAccount, useConfig } from 'wagmi';
import { readContract, writeContract as sendContract } from 'wagmi/actions';
import type { UseFormSetValue } from 'react-hook-form';

import { useRouter } from '@/i18n/routing';
import { writeContract } from '@/lib/contracts/write';
import { chain, deployment, isLocal, usdcAddress } from '@/lib/config/network';
import { erc20Abi, vaultFactoryAbi } from '@/lib/contracts';
import { bigBlocksKey, isBigBlocksSlow, isNoCoreAccount, readBigBlocks, setBigBlocks } from '@/lib/hooks/useBigBlocks';
import { useTermsAcceptance } from '@/lib/hooks/useTermsAcceptance';
import { useTx } from '@/lib/hooks/useTx';
import { txFlow } from '@/lib/txStatus';
import { createAgentKey, saveAgentKey, type AgentKey } from '@/lib/hyperliquid/agentKey';
import { toVaultParams, TradingMode, type CreateVaultFormValues } from '@/lib/types/vault';
import { referralKey } from '@/lib/referrals/code';
import { USDC_DECIMALS } from '@/lib/utils/format';
import { useQueryClient } from '@tanstack/react-query';

import { coreGasWei, creationGas, type Step } from './formMath';

/** The API key made for a vault being created, until the receipt names the vault it is saved under. */
let pendingKey: AgentKey | null = null;

/** The create flow: Terms, API key, USDC approval, big blocks when the market list needs them, createVault, then on
 *  to the new vault's page. */
export function useCreateVault(
  setValue: UseFormSetValue<CreateVaultFormValues>,
  creationFee: bigint | undefined,
  minCoreGas: bigint | undefined,
) {
  const t = useTranslations('CreateVault');
  const tt = useTranslations('Tx');
  const router = useRouter();
  const config = useConfig();
  const queryClient = useQueryClient();
  const { address } = useAccount();
  const tx = useTx();
  const { ensureAccepted } = useTermsAcceptance();
  const [step, setStep] = useState<Step>('form');
  // The Terms are signed once per wallet; after that `ensureAccepted` answers at once, so this only lights the step.
  const [termsSigned, setTermsSigned] = useState(false);
  // The form shows the address; the key itself waits in `pendingKey` (module scope, not React state) until the vault
  // exists and it can be saved under the vault's name.
  const [agentAddress, setAgentAddress] = useState<Address | null>(null);
  // What went wrong in the big-blocks step (not a transaction, so useTx does not see it).
  const [flowError, setFlowError] = useState<string | null>(null);
  const factory = deployment?.factory;

  const generateKey = () => {
    const key = createAgentKey();
    pendingKey = key;
    setAgentAddress(key.address);
    setValue('initialAgent', key.address, { shouldValidate: true });
  };

  /**
   * A creation past a normal block's gas needs the wallet on big blocks (knowledge W9, B1). The wallet signs the
   * switch itself; the site then waits for the RPC to confirm it. Already on big blocks: nothing to sign.
   */
  const ensureBigBlocks = async (wallet: Address): Promise<boolean> => {
    try {
      if (await readBigBlocks(config, wallet)) return true;
      await setBigBlocks(config, wallet, true);
      return true;
    } catch (cause) {
      const message = cause instanceof BaseError ? cause.shortMessage : cause instanceof Error ? cause.message : '';
      // Declined in the wallet: back to the form quietly, as with any other refused signature.
      if (/reject|denied|cancel/i.test(message)) return false;
      setFlowError(
        isNoCoreAccount(cause)
          ? t('bigBlocksNoAccount')
          : isBigBlocksSlow(cause)
            ? t('bigBlocksSlow')
            : t('bigBlocksFailed', { reason: message || tt('failed') }),
      );
      return false;
    } finally {
      await queryClient.invalidateQueries({ queryKey: bigBlocksKey(wallet) });
    }
  };

  const onSubmit = async (input: CreateVaultFormValues) => {
    if (!factory || !address) return;
    setFlowError(null);
    // The signed Terms first, before a key is made or the wallet is asked for anything.
    setStep('terms');
    if (!(await ensureAccepted())) return setStep('form');
    setTermsSigned(true);
    // API-key mode with no key given: create one here, so the new vault can trade from this browser right away.
    let key = pendingKey;
    if (input.mode === TradingMode.Agent && !input.initialAgent && !key) {
      key = pendingKey = createAgentKey();
      setAgentAddress(key.address);
    }
    const values = key && !input.initialAgent ? { ...input, initialAgent: key.address } : input;
    const seed = parseUnits(values.seedUsdc.toString(), USDC_DECIMALS);
    const total = seed;

    const allowance = await readContract(config, {
      address: usdcAddress,
      abi: erc20Abi,
      functionName: 'allowance',
      args: [address, factory],
    });
    txFlow.start(allowance < total ? 3 : 2);
    if (allowance < total) {
      setStep('approving');
      const approved = await tx.run(
        () =>
          writeContract(config, {
            address: usdcAddress,
            abi: erc20Abi,
            functionName: 'approve',
            args: [factory, total],
            chainId: chain.id,
          }),
        { title: tt('approveSeed.title'), note: tt('approveSeed.note') },
      );
      if (!approved) return setStep('form');
    }

    // Only a public vault lists markets at creation; the devnet's blocks hold any list.
    const gas = creationGas(values.mode === TradingMode.Strict ? values.markets.length : 0);
    const bigBlock = gas.bigBlock && !isLocal;
    if (bigBlock) {
      setStep('bigBlocks');
      if (!(await ensureBigBlocks(address))) return setStep('form');
    }

    setStep('creating');
    const create = {
      address: factory,
      abi: vaultFactoryAbi,
      functionName: 'createVault',
      // The third argument is the referral code's key (zero for none): its owner becomes the vault's leader referrer.
      args: [toVaultParams(values), seed, referralKey(values.referralCode)],
      value: (creationFee ?? 0n) + coreGasWei(values.gasHype, minCoreGas),
      chainId: chain.id,
    } as const;
    const created = await tx.run(
      () =>
        // In a big block the limit is the one the form showed (formMath creationGas); otherwise the usual estimate.
        bigBlock ? sendContract(config, { ...create, gas: gas.limit }) : writeContract(config, create),
      { title: tt('createVault.title'), note: tt('createVault.note') },
    );
    if (!created) return setStep('form');

    const [event] = parseEventLogs({ abi: vaultFactoryAbi, logs: created.logs, eventName: 'VaultCreated' });
    const vault = event.args.vault as Address;
    // Only a key generated here is ours to keep; an address typed in belongs to a key held elsewhere.
    if (key && values.initialAgent.toLowerCase() === key.address.toLowerCase()) saveAgentKey(vault, key);
    pendingKey = null;
    setStep('created');

    // No activation transaction: the vault activates itself on its first deposit, order or withdrawal; in API-key
    // mode the vault page offers it to trade before that, and applies the referral code once the key is live. The
    // vault page also offers the switch back to normal blocks while the wallet is on big blocks.
    router.push(`/vault/${vault}`);
  };

  return { step, termsSigned, agentAddress, generateKey, onSubmit, txError: tx.error ?? flowError };
}
