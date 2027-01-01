'use client';

import { parseAbi, parseSignature, type Address, type Hash, type Hex } from 'viem';
import { useTranslations } from 'next-intl';
import { useRef } from 'react';
import { useConfig } from 'wagmi';
import { getAccount, getBlock, readContract, signTypedData } from 'wagmi/actions';

import { PERMIT_TTL_S } from '@/lib/config/constants';
import { isUserRejection } from '@/lib/contracts/rejection';
import { writeContract } from '@/lib/contracts/write';
import { chain, usdcAddress } from '@/lib/config/network';
import { erc20Abi, OpenVault } from '@/lib/contracts';

import { useTx } from './useTx';

/** EIP-2612 reads on USDC; `version()` is Circle's (FiatToken) way to give the permit domain version. */
const permitAbi = parseAbi([
  'function name() view returns (string)',
  'function version() view returns (string)',
  'function nonces(address owner) view returns (uint256)',
]);

/** Every OpenVault write the UI makes, each wrapped in send → receipt → refresh. */
export function useVaultActions(vault: Address) {
  const config = useConfig();
  const tx = useTx();
  const base = { address: vault, chainId: chain.id } as const;
  const t = useTranslations('Tx');
  // The wallet could not sign the last permit (not a refusal by the user): the caller falls back to approve.
  const permitFailed = useRef(false);
  /** tx.run with the corner status: what this transaction is and what happens next. */
  const run = (key: string, send: () => Promise<Hash>) =>
    tx.run(send, { title: t(`${key}.title`), note: t.has(`${key}.note`) ? t(`${key}.note`) : undefined });

  return {
    ...tx,
    permitFailed: () => permitFailed.current,
    approveUsdc: (amount: bigint) =>
      run('approveUsdc', () =>
        writeContract(config, {
          address: usdcAddress,
          abi: erc20Abi,
          functionName: 'approve',
          // Exactly this deposit, never an open-ended allowance: nothing is left for the vault to take later.
          args: [vault, amount],
          chainId: chain.id,
        }),
      ),
    /** `referralCode`: the code's bytes32 key (lib/referrals/code), sets the caller's referrer if they have none. */
    deposit: (assets: bigint, maxPrice: bigint, referralCode?: Hex) =>
      run('deposit', () =>
        referralCode
          ? writeContract(config, {
              ...base,
              abi: OpenVault.deposit,
              functionName: 'deposit',
              args: [assets, maxPrice, referralCode],
            })
          : writeContract(config, {
              ...base,
              abi: OpenVault.deposit,
              functionName: 'deposit',
              args: [assets, maxPrice],
            }),
      ),
    /**
     * A deposit without an approve transaction: the wallet first signs a permit for exactly `assets` (free, no gas),
     * then sends the deposit. Wallets that cannot sign permits fall back to approve + deposit in the caller.
     */
    depositWithPermit: (assets: bigint, maxPrice: bigint, referralCode?: Hex) =>
      run('depositWithPermit', async () => {
        const owner = getAccount(config).address;
        if (!owner) throw new Error('No wallet connected');
        const read = (functionName: 'name' | 'version') =>
          readContract(config, { address: usdcAddress, abi: permitAbi, functionName, chainId: chain.id });
        const [name, version, nonce] = await Promise.all([
          read('name'),
          read('version').catch(() => '1'),
          readContract(config, {
            address: usdcAddress,
            abi: permitAbi,
            functionName: 'nonces',
            args: [owner],
            chainId: chain.id,
          }),
        ]);
        // The chain's clock, not the browser's: they can differ (a devnet, a wrong system clock).
        const latest = await getBlock(config, { chainId: chain.id });
        const deadline = latest.timestamp + PERMIT_TTL_S;
        permitFailed.current = false;
        const signature = await signTypedData(config, {
          domain: { name, version, chainId: chain.id, verifyingContract: usdcAddress },
          types: {
            Permit: [
              { name: 'owner', type: 'address' },
              { name: 'spender', type: 'address' },
              { name: 'value', type: 'uint256' },
              { name: 'nonce', type: 'uint256' },
              { name: 'deadline', type: 'uint256' },
            ],
          },
          primaryType: 'Permit',
          message: { owner, spender: vault, value: assets, nonce, deadline },
        }).catch((cause: unknown) => {
          permitFailed.current = !isUserRejection(cause);
          throw cause;
        });
        const { r, s, v, yParity } = parseSignature(signature);
        const vv = Number(v ?? BigInt(27 + yParity));
        return referralCode
          ? writeContract(config, {
              ...base,
              abi: OpenVault.depositWithPermit,
              functionName: 'depositWithPermit',
              args: [assets, maxPrice, referralCode, deadline, vv, r, s],
            })
          : writeContract(config, {
              ...base,
              abi: OpenVault.depositWithPermit,
              functionName: 'depositWithPermit',
              args: [assets, maxPrice, deadline, vv, r, s],
            });
      }),
    claimHeld: (to: Address) =>
      run('claimHeld', () =>
        writeContract(config, { ...base, abi: OpenVault.claimHeld, functionName: 'claimHeld', args: [to] }),
      ),
    /** Burns `shares` at the exit price less the fixed closing charge (reverts under `minAssets`); an API vault
     *  takes `markets`, the perps its closing rounds reduce. Paid at once when HyperEVM holds the USDC. */
    withdraw: (shares: bigint, minAssets: bigint, markets: readonly number[]) =>
      run('withdraw', () =>
        writeContract(config, {
          ...base,
          abi: OpenVault.withdraw,
          functionName: 'withdraw',
          args: [shares, minAssets, markets],
        }),
      ),
    sellUntrackedSpot: (token: bigint, spotIndex: bigint) =>
      run('sellUntrackedSpot', () =>
        writeContract(config, {
          ...base,
          abi: OpenVault.sellUntrackedSpot,
          functionName: 'sellUntrackedSpot',
          args: [token, spotIndex],
        }),
      ),
    /** Pays what it can in request order (each at most its shares at the share price now, less its charge), sends a
     *  closing round while the queue is short (a public vault a chunk per call; an API vault reduces `markets`, the
     *  perps the caller lists: the open positions, useCloseList) and asks HyperCore for the USDC still missing:
     *  whatever is due for withdrawal `id`. Anyone may call it. */
    processWithdrawal: (id: bigint, markets: readonly number[]) =>
      run('processWithdrawal', () =>
        writeContract(config, {
          ...base,
          abi: OpenVault.processWithdrawal,
          functionName: 'processWithdrawal',
          args: [id, markets],
        }),
      ),
    checkpoint: () =>
      run('checkpoint', () =>
        writeContract(config, { ...base, abi: OpenVault.checkpoint, functionName: 'checkpoint' }),
      ),
    activate: () =>
      run('activate', () => writeContract(config, { ...base, abi: OpenVault.activate, functionName: 'activate' })),
    /** Public vault, draft only, leader: lists more markets (order asset ids: perps, 10000 + spot index, HIP-3 ids),
     *  each batch sized to fit a small block (the creation gas model's per-market figures). */
    listMarkets: (markets: readonly number[]) =>
      run('listMarkets', () =>
        writeContract(config, { ...base, abi: OpenVault.listMarkets, functionName: 'listMarkets', args: [markets] }),
      ),
    /** Public vault, draft only, leader: fixes the market list for good and activates the vault (deposits and orders
     *  revert `NotStarted` until then). */
    start: () => run('start', () => writeContract(config, { ...base, abi: OpenVault.start, functionName: 'start' })),
    deployToCore: () =>
      run('deployToCore', () =>
        writeContract(config, { ...base, abi: OpenVault.deployToCore, functionName: 'deployToCore' }),
      ),
    withdrawFromCore: (usd: bigint) =>
      run('withdrawFromCore', () =>
        writeContract(config, {
          ...base,
          abi: OpenVault.withdrawFromCore,
          functionName: 'withdrawFromCore',
          args: [usd],
        }),
      ),
    fundCoreGas: (value: bigint) =>
      run('fundCoreGas', () =>
        writeContract(config, { ...base, abi: OpenVault.fundCoreGas, functionName: 'fundCoreGas', value }),
      ),
    setAgent: (agent: Address) =>
      run('setAgent', () =>
        writeContract(config, { ...base, abi: OpenVault.setAgent, functionName: 'setAgent', args: [agent] }),
      ),
    addPerpDex: (dex: number) =>
      run('addPerpDex', () =>
        writeContract(config, { ...base, abi: OpenVault.addPerpDex, functionName: 'addPerpDex', args: [dex] }),
      ),
    trackSpot: (token: number, spotIndex: number) =>
      run('trackSpot', () =>
        writeContract(config, {
          ...base,
          abi: OpenVault.trackSpot,
          functionName: 'trackSpot',
          args: [BigInt(token), BigInt(spotIndex)],
        }),
      ),
    trackCoreVault: (coreVault: Address) =>
      run('trackCoreVault', () =>
        writeContract(config, {
          ...base,
          abi: OpenVault.trackCoreVault,
          functionName: 'trackCoreVault',
          args: [coreVault],
        }),
      ),
    /**
     * Stops the vault (or records a drawdown sighting): the same transaction cancels `stop.cancels` and closes all of
     * every position (`stop.markets`; a strict vault closes its own). See useStopArgs.
     */
    triggerEmergency: (
      overdueId: bigint,
      stop: { markets: readonly number[]; cancels: readonly { asset: number; oid: bigint }[] },
    ) =>
      run('triggerEmergency', () =>
        writeContract(config, {
          ...base,
          abi: OpenVault.triggerEmergency,
          functionName: 'triggerEmergency',
          args: [overdueId, stop.markets, stop.cancels.map((c) => c.asset), stop.cancels.map((c) => c.oid)],
        }),
      ),
    /** After a stop: pays up to `maxHolders` holders their share of each round (a call may only bring USDC over). */
    distribute: (maxHolders: bigint) =>
      run('distribute', () =>
        writeContract(config, { ...base, abi: OpenVault.distribute, functionName: 'distribute', args: [maxHolders] }),
      ),
    placeOrder: (order: {
      asset: number;
      isBuy: boolean;
      limitPx: bigint;
      sz: bigint;
      reduceOnly: boolean;
      tif: number;
      cloid: bigint;
    }) =>
      run('placeOrder', () =>
        writeContract(config, {
          ...base,
          abi: OpenVault.placeOrder,
          functionName: 'placeOrder',
          args: [order.asset, order.isBuy, order.limitPx, order.sz, order.reduceOnly, order.tif, order.cloid],
        }),
      ),
    /** Strict mode: lets `trader` place orders until `expiry` and sends it `value` HYPE for gas (zero revokes). */
    setTrader: (trader: Address, expiry: bigint, value: bigint) =>
      run('setTrader', () =>
        writeContract(config, {
          ...base,
          abi: OpenVault.setTrader,
          functionName: 'setTrader',
          args: [trader, expiry],
          value,
        }),
      ),
    emergencyClose: (markets: readonly number[]) =>
      run('emergencyClose', () =>
        writeContract(config, {
          ...base,
          abi: OpenVault.emergencyClose,
          functionName: 'emergencyClose',
          args: [markets],
        }),
      ),
    revokeAgent: () =>
      run('revokeAgent', () =>
        writeContract(config, { ...base, abi: OpenVault.revokeAgent, functionName: 'revokeAgent' }),
      ),
    /** Approves the factory's current builder fee for the vault's HyperCore account: anyone for a rate no higher than
     *  the vault's, the leader for a raise (or to resend it). Does nothing otherwise. */
    approveBuilder: () =>
      run('approveBuilder', () =>
        writeContract(config, { ...base, abi: OpenVault.approveBuilder, functionName: 'approveBuilder' }),
      ),
    /** Strict mode: puts listed market `asset` (spot tokens as 10000 + spot index) the walks stopped reading back in the
     *  active set; anyone. */
    reactivate: (asset: number) =>
      run('reactivate', () =>
        writeContract(config, { ...base, abi: OpenVault.reactivate, functionName: 'reactivate', args: [asset] }),
      ),
    recover: (kind: number, args: `0x${string}`) =>
      run('recover', () =>
        writeContract(config, { ...base, abi: OpenVault.recover, functionName: 'recover', args: [kind, args] }),
      ),
    moveUsdc: (usd: bigint, toPerp: boolean) =>
      run('moveUsdc', () =>
        writeContract(config, { ...base, abi: OpenVault.moveUsdc, functionName: 'moveUsdc', args: [usd, toPerp] }),
      ),
    /** Strict mode: moves `usd` (6 decimals) of USDC margin from the main perp dex to HIP-3 dex `dex`, or back. */
    moveDexUsdc: (dex: number, usd: bigint, toDex: boolean) =>
      run('moveDexUsdc', () =>
        writeContract(config, {
          ...base,
          abi: OpenVault.moveDexUsdc,
          functionName: 'moveDexUsdc',
          args: [dex, usd, toDex],
        }),
      ),
    emergencyCancel: (asset: number, orderId: bigint) =>
      run('emergencyCancel', () =>
        writeContract(config, {
          ...base,
          abi: OpenVault.emergencyCancel,
          functionName: 'emergencyCancel',
          args: [asset, orderId],
        }),
      ),
    cancelOrder: (asset: number, cloid: bigint) =>
      run('cancelOrder', () =>
        writeContract(config, {
          ...base,
          abi: OpenVault.cancelOrder,
          functionName: 'cancelOrder',
          args: [asset, cloid],
        }),
      ),
  };
}
