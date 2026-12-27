import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { parseEventLogs, parseUnits, type Address } from 'viem';
import { useAccount, useConfig } from 'wagmi';
import { readContract } from 'wagmi/actions';
import type { UseFormSetValue } from 'react-hook-form';

import { useRouter } from '@/i18n/routing';
import { writeContract } from '@/lib/contracts/write';
import { chain, deployment, usdcAddress } from '@/lib/config/network';
import { erc20Abi, vaultFactoryAbi } from '@/lib/contracts';
import { useTermsAcceptance } from '@/lib/hooks/useTermsAcceptance';
import { useTx } from '@/lib/hooks/useTx';
import { txFlow } from '@/lib/txStatus';
import { createAgentKey, saveAgentKey, type AgentKey } from '@/lib/hyperliquid/agentKey';
import { toVaultParams, TradingMode, type CreateVaultFormValues } from '@/lib/types/vault';
import { USDC_DECIMALS } from '@/lib/utils/format';

import { coreGasWei, type Step } from './formMath';

/** The create flow: Terms, API key, USDC approval, createVault, then on to the new vault's page. */
export function useCreateVault(
  setValue: UseFormSetValue<CreateVaultFormValues>,
  creationFee: bigint | undefined,
  minCoreGas: bigint | undefined,
) {
  const tt = useTranslations('Tx');
  const router = useRouter();
  const config = useConfig();
  const { address } = useAccount();
  const tx = useTx();
  const { ensureAccepted } = useTermsAcceptance();
  const [step, setStep] = useState<Step>('form');
  // The Terms are signed once per wallet; after that `ensureAccepted` answers at once, so this only lights the step.
  const [termsSigned, setTermsSigned] = useState(false);
  const [agentKey, setAgentKey] = useState<AgentKey | null>(null);
  const factory = deployment?.factory;

  const generateKey = () => {
    const key = createAgentKey();
    setAgentKey(key);
    setValue('initialAgent', key.address, { shouldValidate: true });
  };

  const onSubmit = async (input: CreateVaultFormValues) => {
    if (!factory || !address) return;
    // The signed Terms first, before a key is made or the wallet is asked for anything.
    setStep('terms');
    if (!(await ensureAccepted())) return setStep('form');
    setTermsSigned(true);
    // API-key mode with no key given: create one here, so the new vault can trade from this browser right away.
    let key = agentKey;
    if (input.mode === TradingMode.Agent && !input.initialAgent && !key) {
      key = createAgentKey();
      setAgentKey(key);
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

    setStep('creating');
    const created = await tx.run(
      () =>
        writeContract(config, {
          address: factory,
          abi: vaultFactoryAbi,
          functionName: 'createVault',
          args: [toVaultParams(values), seed],
          value: (creationFee ?? 0n) + coreGasWei(values.gasHype, minCoreGas),
          chainId: chain.id,
        }),
      { title: tt('createVault.title'), note: tt('createVault.note') },
    );
    if (!created) return setStep('form');

    const [event] = parseEventLogs({ abi: vaultFactoryAbi, logs: created.logs, eventName: 'VaultCreated' });
    const vault = event.args.vault as Address;
    // Only a key generated here is ours to keep; an address typed in belongs to a key held elsewhere.
    if (key && values.initialAgent.toLowerCase() === key.address.toLowerCase()) saveAgentKey(vault, key);
    setStep('created');

    // No activation transaction: the vault activates itself on its first deposit, order or withdrawal; in API-key
    // mode the vault page offers it to trade before that, and applies the referral code once the key is live.
    router.push(`/vault/${vault}`);
  };

  return { step, termsSigned, agentKey, generateKey, onSubmit, txError: tx.error };
}
