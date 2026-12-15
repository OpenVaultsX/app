'use client';

import React, { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { encodeFunctionData, parseAbi, parseUnits, serializeTransaction, type Address, type Hex } from 'viem';
import { useAccount, usePublicClient } from 'wagmi';

import { chain, isLocal, usdcAddress } from '@/lib/config/network';
import Button from '@/ui/Button/Button';

import styles from './FaucetButton.module.scss';

const devUsdcAbi = parseAbi(['function mint(address to, uint256 amount)']);
/** anvil's account #0 is unlocked on the devnet, so the devnet can sign the mint itself: no wallet involved. */
const DEVNET_FUNDER: Address = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const HYPE_100 = '0x56BC75E2D63100000';

type QueuedTx = {
  hash: Hex;
  type: Hex;
  chainId: Hex;
  nonce: Hex;
  to: Address;
  value: Hex;
  input: Hex;
  gas: Hex;
  gasPrice?: Hex;
  maxFeePerGas?: Hex;
  maxPriorityFeePerGas?: Hex;
  r: Hex;
  s: Hex;
  v: Hex;
  yParity?: Hex;
};

/** The signed raw form of a transaction the node returned as JSON. */
const resign = (tx: QueuedTx): Hex => {
  const base = {
    chainId: Number(tx.chainId),
    nonce: Number(tx.nonce),
    to: tx.to,
    value: BigInt(tx.value),
    data: tx.input,
    gas: BigInt(tx.gas),
  };
  return tx.type === '0x2'
    ? serializeTransaction(
        {
          ...base,
          type: 'eip1559',
          maxFeePerGas: BigInt(tx.maxFeePerGas ?? 0),
          maxPriorityFeePerGas: BigInt(tx.maxPriorityFeePerGas ?? 0),
        },
        { r: tx.r, s: tx.s, yParity: Number(tx.yParity ?? tx.v) },
      )
    : serializeTransaction(
        { ...base, type: 'legacy', gasPrice: BigInt(tx.gasPrice ?? 0) },
        { r: tx.r, s: tx.s, v: BigInt(tx.v) },
      );
};

/**
 * Devnet only: 100 HYPE for gas and 10,000 test USDC to the connected wallet, done by the devnet itself (anvil RPC
 * methods), so it works whatever network the wallet is set to. Also warns when the wallet's chain 31337 is another
 * node (e.g. an old "Localhost 8545"), because then its transactions never reach this devnet.
 */
const FaucetButton: React.FC = () => {
  const t = useTranslations('Header');
  const { address, connector } = useAccount();
  const client = usePublicClient({ chainId: chain.id });
  const queryClient = useQueryClient();
  const [state, setState] = useState<'idle' | 'pending' | 'done' | 'error'>('idle');
  const [walletElsewhere, setWalletElsewhere] = useState(false);
  // The warning stays a small mark by the button; its text opens on click, so it never covers the page.
  const [warningOpen, setWarningOpen] = useState(false);

  // Compare the wallet's view of the chain with ours: a different block height means a different node.
  useEffect(() => {
    if (!isLocal || !connector || !client) return;
    let cancelled = false;
    const check = async () => {
      try {
        const provider = (await connector.getProvider()) as {
          request: (args: { method: string }) => Promise<string>;
        };
        const [theirs, ours] = await Promise.all([
          provider.request({ method: 'eth_blockNumber' }),
          client.getBlockNumber(),
        ]);
        if (!cancelled) setWalletElsewhere(Math.abs(Number(BigInt(theirs) - ours)) > 20);
      } catch {
        if (!cancelled) setWalletElsewhere(false);
      }
    };
    // Once per connection: asking the wallet repeatedly makes some wallets pop up.
    void check();
    return () => {
      cancelled = true;
    };
  }, [connector, client]);

  // After the devnet is recreated every address starts again at nonce 0, but the wallet keeps counting from where it
  // was, so its new transactions wait forever in the devnet's queue. Move the address's nonce to the first waiting
  // transaction and send them again (already signed), so what the user confirmed in the wallet goes through.
  useEffect(() => {
    if (!isLocal || !address || !client) return;
    const release = async () => {
      const pool = (await client.request({ method: 'txpool_content' as never })) as {
        queued?: Record<string, Record<string, QueuedTx>>;
      };
      const entry = Object.entries(pool.queued ?? {}).find(([from]) => from.toLowerCase() === address.toLowerCase());
      if (!entry) return;
      const txs = Object.values(entry[1]).sort((a, b) => Number(a.nonce) - Number(b.nonce));
      const raws = txs.map(resign);
      for (const tx of txs) {
        await client.request({ method: 'anvil_dropTransaction' as never, params: [tx.hash] as never });
      }
      await client.request({ method: 'anvil_setNonce' as never, params: [address, txs[0].nonce] as never });
      for (const raw of raws) {
        await client.request({ method: 'eth_sendRawTransaction' as never, params: [raw] as never });
      }
      await queryClient.invalidateQueries();
    };
    void release().catch(() => undefined);
    const id = setInterval(() => void release().catch(() => undefined), 5_000);
    return () => clearInterval(id);
  }, [address, client, queryClient]);

  if (!isLocal || !address || !client) return null;

  const fund = async () => {
    setState('pending');
    try {
      await client.request({ method: 'anvil_setBalance' as never, params: [address, HYPE_100] as never });
      const hash = (await client.request({
        method: 'eth_sendTransaction' as never,
        params: [
          {
            from: DEVNET_FUNDER,
            to: usdcAddress,
            data: encodeFunctionData({
              abi: devUsdcAbi,
              functionName: 'mint',
              args: [address, parseUnits('10000', 6)],
            }),
          },
        ] as never,
      })) as `0x${string}`;
      await client.waitForTransactionReceipt({ hash });
      await queryClient.invalidateQueries();
      setState('done');
    } catch {
      setState('error');
    }
  };

  return (
    <span className={styles.faucet}>
      <Button
        size="small"
        theme="secondary"
        loading={state === 'pending'}
        onClick={fund}
        title={t('faucet')}
      >
        {state === 'done' ? t('faucetDone') : state === 'error' ? t('faucetRetry') : t('faucetShort')}
      </Button>
      {walletElsewhere ? (
        <button
          type="button"
          className={styles.mark}
          aria-expanded={warningOpen}
          aria-label={t('walletElsewhereShort')}
          title={t('walletElsewhereShort')}
          onClick={() => setWarningOpen((open) => !open)}
        >
          !
        </button>
      ) : null}
      {walletElsewhere && warningOpen ? (
        <span
          className={styles.warning}
          role="status"
        >
          {t('walletElsewhere', { rpc: chain.rpcUrls.default.http[0] })}
          <button
            type="button"
            className={styles.close}
            aria-label={t('walletElsewhereClose')}
            onClick={() => setWarningOpen(false)}
          >
            ×
          </button>
        </span>
      ) : null}
    </span>
  );
};

export default FaucetButton;
