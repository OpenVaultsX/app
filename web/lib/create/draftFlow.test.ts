import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BaseError,
  decodeFunctionData,
  encodeAbiParameters,
  encodeErrorResult,
  encodeFunctionResult,
  multicall3Abi,
  numberToHex,
  pad,
  type Hash,
  type Hex,
} from 'viem';
import { connect, waitForTransactionReceipt } from 'wagmi/actions';
import { createConfig, createConnector, custom, type Config } from 'wagmi';

import { chain as network } from '@/lib/config/network';
import { openVaultAbi } from '@/lib/contracts';
import { isUserRejection } from '@/lib/contracts/rejection';
import { decodeRevert } from '@/lib/contracts/revert';
import { splitMarkets } from '@/lib/create/draftPlan';
import { dropDraft, dropMarket, keepDraft, loadDraft } from '@/lib/create/draftStore';

import type { TxRunner } from './createFlow';
import { draftFlow } from './draftFlow';

/** The flow against a wallet and a vault that answer as each test says (wagmi over a fake provider and RPC), as
 *  createFlow.test does; `open` is a page opening, with a new flow. */

/** useTx's runner without React (see createFlow.test). */
function txRunner(config: Config): TxRunner {
  let lastError: string | null = null;
  let declined = false;
  return {
    lastError: () => lastError,
    declined: () => declined,
    async run(send: () => Promise<Hash>) {
      lastError = null;
      declined = false;
      try {
        const receipt = await waitForTransactionReceipt(config, { hash: await send() });
        if (receipt.status !== 'success') throw new Error('reverted');
        return receipt;
      } catch (cause) {
        const revert = decodeRevert(cause);
        lastError = revert
          ? `errors.${revert.name}`
          : cause instanceof BaseError
            ? cause.shortMessage
            : cause instanceof Error
              ? cause.message
              : 'failed';
        declined = isUserRejection(cause);
        return null;
      }
    },
  };
}

const ME = '0x1111111111111111111111111111111111111111';
const VAULT = '0x2222222222222222222222222222222222222222';
const word = (n: number) => pad(numberToHex(n), { size: 32 });

/** A list three transactions long after the creation: the creation's part, two full batches and a short one. */
const CHOSEN = Array.from({ length: 150 }, (_, i) => i);
const PLAN = splitMarkets(CHOSEN);

/** The vault on chain. */
let listed: Set<number>;
let isDraft: boolean;
/** Markets the platform no longer allows. */
let banned: Set<number>;
/** The seed is on Hyperliquid: the start goes through. */
let seeded: boolean;
/** What the wallet says of EIP-5792: undefined, no such method. */
let capabilities: Record<string, unknown> | undefined;
/** Every wallet request, in order: a transaction by its function (and markets), a bundle by its calls. */
let asked: string[];
let onAsk: () => void;

const callName = (data: Hex) => {
  const { functionName, args } = decodeFunctionData({ abi: openVaultAbi, data });
  return functionName === 'listMarkets' ? `list ${(args?.[0] as readonly number[]).length}` : functionName;
};
const run = (data: Hex) => {
  const { functionName, args } = decodeFunctionData({ abi: openVaultAbi, data });
  if (functionName === 'listMarkets') {
    const markets = args[0] as readonly number[];
    const bad = markets.find((asset) => banned.has(asset));
    if (bad !== undefined)
      throw revert(encodeErrorResult({ abi: openVaultAbi, errorName: 'MarketNotAllowed', args: [bad] }));
    markets.forEach((asset) => listed.add(asset));
  } else if (functionName === 'start') {
    if (!seeded) throw revert(encodeErrorResult({ abi: openVaultAbi, errorName: 'CoreAccountMissing' }));
    isDraft = false;
  }
};
const revert = (data: Hex) => Object.assign(new Error('execution reverted'), { code: 3, data });

function read(data: Hex): Hex {
  const { functionName, args } = decodeFunctionData({ abi: [...multicall3Abi, ...openVaultAbi], data });
  if (functionName === 'aggregate3') {
    const result = args[0].map(({ callData }) => ({ success: true, returnData: read(callData) }));
    return encodeFunctionResult({ abi: multicall3Abi, functionName, result });
  }
  if (functionName === 'draft') return encodeAbiParameters([{ type: 'bool' }], [isDraft]);
  if (functionName === 'lists')
    return encodeFunctionResult({ abi: openVaultAbi, functionName, result: [[...listed], [], [], []] });
  if (functionName === 'listMarkets' || functionName === 'start') {
    const copy = new Set(listed);
    run(data);
    listed = copy;
    if (functionName === 'start') isDraft = true;
    return '0x';
  }
  throw new Error(`nobody reads ${functionName} here`);
}

const receiptOf = (hash: Hex) => ({
  ...{
    transactionHash: hash,
    status: '0x1',
    logs: [],
    blockNumber: '0x64',
    blockHash: word(9),
    transactionIndex: '0x0',
  },
  ...{ from: ME, to: VAULT, cumulativeGasUsed: '0x1', gasUsed: '0x1', effectiveGasPrice: '0x1', logsBloom: '0x' },
});
let height = 100;
async function rpc({ method, params }: { method: string; params?: unknown }): Promise<unknown> {
  const [first] = (params ?? []) as [Hex & { data: Hex }];
  switch (method) {
    case 'eth_chainId':
      return numberToHex(network.id);
    case 'eth_blockNumber':
      return numberToHex(++height);
    case 'eth_estimateGas':
      return numberToHex(1_000_000);
    case 'eth_getTransactionReceipt':
      return receiptOf(first);
    case 'eth_call':
      return read(first.data);
    default:
      return null;
  }
}

async function open(onStarted: () => void = () => undefined) {
  let sent = 0;
  const bundles = new Map<string, Hex[]>();
  const provider = {
    request: async ({ method, params }: { method: string; params?: unknown }) => {
      const [first] = (params ?? []) as [{ data: Hex; calls: { data: Hex }[] } & Hex];
      switch (method) {
        case 'eth_chainId':
          return numberToHex(network.id);
        case 'eth_sendTransaction':
          onAsk();
          asked.push(callName(first.data));
          run(first.data);
          return word(++sent);
        case 'wallet_getCapabilities':
          if (!capabilities) throw Object.assign(new Error('Method not supported'), { code: 4200 });
          return { [numberToHex(network.id)]: capabilities };
        case 'wallet_sendCalls': {
          onAsk();
          asked.push(`bundle [${first.calls.map(({ data }) => callName(data)).join(', ')}]`);
          const hashes = first.calls.map(({ data }) => {
            run(data);
            return word(++sent);
          });
          bundles.set(word(sent), hashes);
          return { id: word(sent) };
        }
        case 'wallet_getCallsStatus': {
          const hashes = bundles.get(first)!;
          return {
            version: '2.0.0',
            id: first,
            chainId: numberToHex(network.id),
            atomic: false,
            status: 200,
            receipts: hashes.map(receiptOf),
          };
        }
        default:
          return [ME];
      }
    },
  };
  const config = createConfig({
    chains: [network],
    connectors: [
      createConnector(() => ({
        ...{ id: 'test', name: 'Test', type: 'test', getProvider: async () => provider },
        ...{ getAccounts: async () => [ME], getChainId: async () => network.id, isAuthorized: async () => true },
        connect: async () => ({ accounts: [ME], chainId: network.id }) as never,
        ...{ disconnect: async () => undefined, onAccountsChanged: () => undefined },
        ...{ onChainChanged: () => undefined, onDisconnect: () => undefined },
      })),
    ],
    multiInjectedProviderDiscovery: false,
    storage: null,
    pollingInterval: 10,
    transports: { [network.id]: custom({ request: rpc }, { retryCount: 0 }) } as never,
  });
  await connect(config, { connector: config.connectors[0] } as never);
  const flow = draftFlow({
    config,
    vault: () => VAULT,
    leader: () => ME,
    planned: () => loadDraft(ME, VAULT)?.batches ?? [],
    tx: txRunner(config),
    ensureAccepted: async () => true,
    invalidate: async () => undefined,
    finished: async () => {
      dropDraft(ME, VAULT);
      onStarted();
    },
    refresh: () => undefined,
    text: { switched: () => 'switched', revert: (name) => `errors.${name}`, failed: () => 'failed' },
  });
  return {
    ...flow,
    halt: () => flow.state().halt,
    /** The hook's removeAndRun: the market off the kept list, then every step left. */
    removeAndRun: (asset: number) => {
      dropMarket(ME, VAULT, asset);
      return flow.run();
    },
  };
}

let kept: Map<string, string>;
beforeEach(() => {
  listed = new Set(PLAN.create);
  isDraft = true;
  banned = new Set();
  seeded = true;
  capabilities = undefined;
  asked = [];
  onAsk = () => undefined;
  kept = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  });
  vi.stubGlobal('window', { dispatchEvent: () => true });
  keepDraft(ME, { vault: VAULT, name: 'Desk', markets: CHOSEN, batches: PLAN.batches });
  return () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  };
});

const lists = PLAN.batches.map((batch) => `list ${batch.length}`);

describe('a draft set up one transaction per step (no EIP-5792)', () => {
  it('lists every batch in order, then starts, and lets the kept list go', async () => {
    expect(PLAN.batches.length).toBeGreaterThan(1);
    const started = vi.fn();
    const { run: go } = await open(started);
    await go();
    expect(asked).toEqual([...lists, 'start']);
    expect([...listed]).toEqual(CHOSEN);
    expect(isDraft).toBe(false);
    expect(started).toHaveBeenCalledOnce();
    expect(loadDraft(ME, VAULT)).toBeNull();
  });

  it('goes on from what the chain lists: a batch listed before is not sent again', async () => {
    PLAN.batches[0].forEach((asset) => listed.add(asset));
    const { run: go } = await open();
    await go();
    expect(asked).toEqual([...lists.slice(1), 'start']);
  });

  it('stops where the wallet was declined, and tries that step again', async () => {
    onAsk = () => {
      if (asked.length === 1) throw Object.assign(new Error('User rejected the request.'), { code: 4001 });
    };
    const first = await open();
    await first.run();
    expect(first.halt()).toEqual({ kind: 'declined', at: { step: 'markets', batch: 1 } });
    expect(asked).toEqual(lists.slice(0, 1));
    onAsk = () => undefined;
    const again = await open();
    await again.run();
    expect(asked).toEqual([...lists, 'start']);
  });

  it('starts with what is listed now, leaving the rest out', async () => {
    const { startNow } = await open();
    await startNow();
    expect(asked).toEqual(['start']);
    expect([...listed]).toEqual(PLAN.create);
  });

  it('waits for the seed before the start', async () => {
    seeded = false;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true });
    const { run: go, halt } = await open();
    const going = go();
    await vi.waitUntil(() => asked.length === lists.length);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(asked).toEqual(lists);
    seeded = true;
    await vi.advanceTimersByTimeAsync(2_000);
    await going;
    vi.useRealTimers();
    expect([asked.at(-1), halt()]).toEqual(['start', null]);
  });
});

describe('a market the platform no longer allows', () => {
  it('is named before the wallet is asked for anything, and can be left out', async () => {
    const delisted = PLAN.batches[1][3];
    banned.add(delisted);
    const first = await open();
    await first.run();
    expect(first.halt()).toEqual({ kind: 'notAllowed', at: { step: 'markets', batch: 1 }, asset: delisted });
    expect(asked).toEqual([]);

    const again = await open();
    await again.removeAndRun(delisted);
    expect(asked).toEqual([lists[0], `list ${PLAN.batches[1].length - 1}`, ...lists.slice(2), 'start']);
    expect(listed.has(delisted)).toBe(false);
    expect(isDraft).toBe(false);
  });
});

describe('a wallet with EIP-5792', () => {
  it('not atomic: every listing in one confirmation, the start after it on its own', async () => {
    capabilities = { atomic: { status: 'unsupported' } };
    const { run: go } = await open();
    await go();
    expect(asked).toEqual([`bundle [${lists.join(', ')}]`, 'start']);
    expect(isDraft).toBe(false);
  });

  it('atomic: bundles that fit a small block together, the start with the last listing', async () => {
    capabilities = { atomic: { status: 'supported' } };
    const { run: go } = await open();
    await go();
    expect(asked).toEqual([...lists.slice(0, -1).map((list) => `bundle [${list}]`), `bundle [${lists.at(-1)}, start]`]);
    expect(isDraft).toBe(false);
  });

  it('that refuses bundles after all: one transaction per step', async () => {
    capabilities = { atomic: { status: 'unsupported' } };
    onAsk = () => {
      if (asked.length === 0 && !refused) {
        refused = true;
        throw Object.assign(new Error('Unsupported chain'), { code: 5710 });
      }
    };
    let refused = false;
    const { run: go } = await open();
    await go();
    expect(asked).toEqual([...lists, 'start']);
  });
});
