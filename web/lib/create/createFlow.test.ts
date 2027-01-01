import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BaseError,
  decodeFunctionData,
  encodeAbiParameters,
  encodeErrorResult,
  encodeEventTopics,
  encodeFunctionData,
  encodeFunctionResult,
  multicall3Abi,
  numberToHex,
  pad,
  toFunctionSelector,
  type AbiFunction,
  zeroAddress,
  type Hash,
  type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { connect, waitForTransactionReceipt } from 'wagmi/actions';
import { createConfig, createConnector, custom, type Config } from 'wagmi';

import { chain as network, deployment } from '@/lib/config/network';
import { erc20Abi, openVaultAbi, vaultFactoryAbi } from '@/lib/contracts';
import { isUserRejection } from '@/lib/contracts/rejection';
import { decodeRevert } from '@/lib/contracts/revert';
import { EMPTY_DRAFT } from '@/lib/create/draft';
import { splitMarkets } from '@/lib/create/draftPlan';
import { loadDraft } from '@/lib/create/draftStore';
import { keepPending, loadPending, notePending, type PendingCreation } from '@/lib/create/pendingCreation';
import { agentStorageKey, createAgentKey, MADE_KEEP_MS, madeStorageKey } from '@/lib/hyperliquid/agentKey';
import { TradingMode, type CreateVaultFormValues } from '@/lib/types/vault';

import { createFlow, transition, type Making, type TxRunner } from './createFlow';

/**
 * The flow against a wallet and a network that answer as each test says (wagmi over a fake provider and RPC), with
 * this browser's storage stubbed and the clock faked where a test waits. `open` is a page opening: a new flow; the
 * one before is detached, as when its screen goes.
 */
const page = {
  opened: [] as string[],
  close: [] as (() => void)[],
};

/** useTx's runner without React: the Terms gate (signed here), send, the receipt, and the error in words (the
 *  translation keys stand for the words). */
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
        const hash = await send();
        const receipt = await waitForTransactionReceipt(config, { hash });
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

/** The words of a halt: their translation keys. */
const text = {
  switched: () => 'making.switched',
  noCoreAccount: () => 'bigBlocks.noAccount',
  bigBlocksRefused: () => 'bigBlocks.refused',
  bigBlocksSlow: () => 'bigBlocks.slow',
  bigBlocksFailed: () => 'bigBlocks.failed',
  lost: () => 'making.lost',
  reverted: () => 'reverted',
  failed: () => 'failed',
};

const ME = '0x1111111111111111111111111111111111111111';
const OTHER = '0x3333333333333333333333333333333333333333';
const VAULT = '0x2222222222222222222222222222222222222222';
const VAULT_2 = '0x6666666666666666666666666666666666666666';
const word = (n: number) => pad(numberToHex(n), { size: 32 });

type Sent = { from: Hex; data: Hex };
/** What the network says of a transaction; throwing stands for an RPC that does not answer. */
type Receipt = (hash: Hex) => object | null;
type Vault = { address: Hex; leader: Hex; name: string; mode?: TradingMode; agent?: Hex };
let receipt: Receipt;
let sent: Sent[];
let known: boolean;
let wallet: Hex;
let kept: Map<string, string>;
/** The factory's vaults, and whether they are activated. */
let vaults: Vault[];
let isActivated: boolean;
/** Off while the RPC does not answer for the factory's list. */
let isListed: boolean;
/** What happens while the vaults are counted, right before the wallet is asked for another. */
let onCount: () => void;
/** What the wallet does with a transaction before it sends it: throwing stands for the person declining. */
let onAsk: (data: Hex) => void | Promise<void>;

const mined = (hash: Hex, status: '0x0' | '0x1', logs: object[] = []) => ({
  ...{ transactionHash: hash, status, logs, blockNumber: '0x64', blockHash: word(9), transactionIndex: '0x0' },
  ...{ from: ME, to: ME, cumulativeGasUsed: '0x1', gasUsed: '0x1', effectiveGasPrice: '0x1', logsBloom: '0x' },
});
const created: Receipt = (hash) =>
  mined(hash, '0x1', [
    {
      ...{ address: ME, blockHash: word(9), blockNumber: '0x64', logIndex: '0x0', transactionHash: hash },
      topics: encodeEventTopics({
        abi: vaultFactoryAbi,
        eventName: 'VaultCreated',
        args: { vault: VAULT, leader: ME },
      }),
      data: encodeAbiParameters([{ type: 'string' }, { type: 'uint8' }, { type: 'uint256' }], ['Desk', 0, 1n]),
    },
  ]);
const silent: Receipt = () => {
  throw new Error('rate limited');
};

const OLD: Vault = { address: '0x4444444444444444444444444444444444444444', leader: ME, name: 'Desk' };
const paramsOf = (data: Hex) => {
  const { functionName, args } = decodeFunctionData({ abi: vaultFactoryAbi, data });
  if (functionName !== 'createVault') throw new Error(`${functionName} makes no vault`);
  return args[0];
};
/** The vault a createVault transaction makes. */
const madeBy = (data: Hex, address: Hex = VAULT): Vault => {
  const { name, mode, initialAgent } = paramsOf(data);
  return { address, leader: ME, name, mode, agent: initialAgent };
};

const ACTIVATE = encodeFunctionData({ abi: openVaultAbi, functionName: 'activate' });
const ALLOWANCE = toFunctionSelector('allowance(address,address)');
// The overload the hook calls (params, seed, referral code); the ABI lists both, in whatever order solc writes them.
const CREATE = toFunctionSelector(
  vaultFactoryAbi.find(
    (item) => item.type === 'function' && item.name === 'createVault' && item.inputs.length === 3,
  ) as AbiFunction,
);
/** Reads of the factory's list and of a vault on it. */
function look(to: Hex, data: Hex): Hex {
  const { functionName, args } = decodeFunctionData({
    abi: [...multicall3Abi, ...vaultFactoryAbi, ...openVaultAbi],
    data,
  });
  if (functionName === 'aggregate3') {
    const result = args[0].map(({ target, callData }) => ({ success: true, returnData: look(target, callData) }));
    return encodeFunctionResult({ abi: multicall3Abi, functionName, result });
  }
  const vault = vaults.find(({ address }) => address === to.toLowerCase());
  if (functionName === 'vaultCount') {
    onCount();
    return word(vaults.length);
  }
  if (functionName === 'vaults') {
    if (!isListed) throw new Error('rate limited');
    return encodeAbiParameters([{ type: 'address[]' }], [vaults.map(({ address }) => address)]);
  }
  if (functionName === 'name') return encodeAbiParameters([{ type: 'string' }], [vault!.name]);
  if (functionName === 'state') {
    const { leader, mode = TradingMode.Strict, agent = zeroAddress } = vault!;
    const none = { emergency: false, totalSupply: 0n, checkpointPrice: 0n, checkpointAt: 0n, lockedShares: 0n };
    const result = { ...none, leader, mode, agent, activated: isActivated, idleAssets: 0n };
    return encodeFunctionResult({
      abi: openVaultAbi,
      functionName,
      result: { ...result, nextWithdrawalId: 0n, emergencyAt: 0n } as never,
    });
  }
  throw new Error(`nobody reads ${functionName} here`);
}
const revert = (data: Hex) => Object.assign(new Error('execution reverted'), { code: 3, data });
/** What a look at the vault's activation finds: here somebody's deposit did it already, so the wallet is asked for
 *  nothing. */
const activated = () => {
  throw revert(encodeErrorResult({ abi: openVaultAbi, errorName: 'AlreadyActivated' }));
};
let onActivate: () => void;
let height = 100;
async function rpc({ method, params }: { method: string; params?: unknown }): Promise<unknown> {
  const [first] = (params ?? []) as [Hex & Sent & { to: Hex }];
  switch (method) {
    case 'eth_chainId':
      return numberToHex(network.id);
    case 'eth_blockNumber':
      return numberToHex(++height);
    case 'eth_estimateGas':
      return numberToHex(1_500_000);
    case 'eth_getBlockByNumber':
      return { number: numberToHex(height), transactions: [] };
    case 'eth_getTransactionReceipt':
      return receipt(first);
    case 'eth_getTransactionByHash':
      return known ? { hash: first, from: ME, to: ME, input: sent.at(-1)?.data, nonce: '0x1', type: '0x2' } : null;
    case 'eth_call':
      if (first.data.startsWith(ALLOWANCE)) return word(0);
      if (first.data === ACTIVATE) {
        onActivate();
        return '0x';
      }
      if (first.data.startsWith(CREATE))
        throw revert(encodeErrorResult({ abi: vaultFactoryAbi, errorName: 'CreationPaused' }));
      return look(first.to, first.data);
    default:
      return null;
  }
}
/** Opens the page; one that was open before is gone. */
async function open() {
  page.close.splice(0).forEach((close) => close());
  page.opened.length = 0;
  const provider = {
    request: async ({ method, params }: { method: string; params?: unknown }) => {
      if (method === 'eth_chainId') return numberToHex(network.id);
      if (method !== 'eth_sendTransaction') return [wallet];
      await onAsk((params as [Sent])[0].data);
      sent.push((params as [Sent])[0]);
      return word(sent.length);
    },
  };
  const config = createConfig({
    chains: [network],
    connectors: [
      createConnector(() => ({
        ...{ id: 'test', name: 'Test', type: 'test', getProvider: async () => provider },
        ...{ getAccounts: async () => [wallet], getChainId: async () => network.id, isAuthorized: async () => true },
        connect: async () => ({ accounts: [wallet], chainId: network.id }) as never,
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
  const flow = createFlow({
    config,
    factory: deployment?.factory,
    wallet: () => ME,
    fees: () => ({ creationFee: 1n, minCoreGas: 1n }),
    tx: txRunner(config),
    ensureAccepted: async () => true,
    invalidate: async () => undefined,
    navigate: (to) => page.opened.push(to),
    onCreated: () => undefined,
    text,
  });
  page.close.push(flow.detach);
  const making = () => flow.state() ?? undefined;
  /** The person picks another account in the wallet. */
  const pick = (account: Hex) => {
    wallet = account;
    config.setState((state) => ({
      ...state,
      connections: new Map(
        [...state.connections].map(([uid, connection]) => [uid, { ...connection, accounts: [account] }] as const),
      ),
    }));
  };
  return { ...flow, making, pick };
}

const values = (mode: TradingMode): CreateVaultFormValues => ({
  ...EMPTY_DRAFT,
  ...{ name: 'Desk', symbol: 'DESK', mode, markets: mode === TradingMode.Strict ? [0, 1] : [] },
});
const steps: Making['steps'] = ['approve', 'create', 'activate'];
const calls = () =>
  sent.map(({ data }) => {
    try {
      return decodeFunctionData({ abi: [...erc20Abi, ...vaultFactoryAbi], data }).functionName;
    } catch {
      return data;
    }
  });
/** The API keys in this browser: those of a vault, and those made for a transaction still without one (kept with
 *  the time they were made). */
const keys = (kind: 'agent' | 'made') =>
  [...kept].flatMap(([slot, value]) =>
    slot.includes(`:${kind}:`) ? [kind === 'made' ? (JSON.parse(value).key as string) : value] : [],
  );
/** A key made for a transaction, as this browser kept it so long ago. */
const madeAgo = (ms: number) => {
  const key = createAgentKey();
  kept.set(madeStorageKey(network.id, key.address), JSON.stringify({ key: key.privateKey, at: Date.now() - ms }));
  return key;
};
const agentOf = (data: Hex) => paramsOf(data).initialAgent;
const keyAddress = (key: string) => privateKeyToAccount(key as Hex).address;

beforeEach(() => {
  receipt = created;
  onActivate = activated;
  onAsk = () => undefined;
  sent = [];
  known = true;
  wallet = ME;
  // An earlier vault of the same leader and name: never taken for the one being made.
  vaults = [OLD];
  isActivated = false;
  isListed = true;
  onCount = () => undefined;
  kept = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
    get length() {
      return kept.size;
    },
    key: (i: number) => [...kept.keys()][i] ?? null,
  });
  vi.stubGlobal('window', { dispatchEvent: () => true });
  return () => {
    page.close.splice(0).forEach((close) => close());
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  };
});

/** A creation sent from a page that is closed before the network has answered. */
async function leaveUnanswered(mode: TradingMode) {
  const page = await open();
  receipt = (hash) => (sent.length < 2 ? created(hash) : silent(hash));
  await page.create(values(mode), steps);
  expect(page.making()?.halt).toEqual({ kind: 'unsure', hash: word(2) });
  return page;
}
const later = (minutes: number) => {
  const now = Date.now;
  vi.spyOn(Date, 'now').mockImplementation(() => now() + minutes * 60_000);
};
/** A clock the test can move on, so that it need not sit through the page's waits. */
const holdClock = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const until = (isSo: () => boolean) => vi.waitUntil(() => pass(1).then(isSo));

describe('a public vault with a long list', () => {
  it('creates with what fits a small block and keeps the rest for the draft’s batches on this screen', async () => {
    const markets = Array.from({ length: 120 }, (_, i) => i);
    const plan = splitMarkets(markets);
    expect(plan.batches.length).toBeGreaterThan(0);
    const { create, making } = await open();
    await create({ ...values(TradingMode.Strict), markets }, steps);
    expect(calls()).toEqual(['approve', 'createVault']);
    expect(paramsOf(sent[1].data).markets).toEqual(plan.create);
    // No platform fee on withdrawals unless the leader chooses one.
    expect(paramsOf(sent[1].data).closeFeeBps).toBe(0);
    expect(loadDraft(ME, VAULT)).toEqual({ vault: VAULT, name: 'Desk', markets, batches: plan.batches });
    expect(making()).toMatchObject({
      vault: VAULT,
      at: 'markets',
      halt: null,
      batches: plan.batches.map((batch) => batch.length),
      created: plan.create.length,
    });
    expect(page.opened).toEqual([]);
  });
});

describe('the platform fee on withdrawals', () => {
  it('is sent as the leader chose it under More settings', async () => {
    const { create } = await open();
    await create({ ...values(TradingMode.Strict), closeFeePct: 0.25 }, steps);
    expect(calls()).toEqual(['approve', 'createVault']);
    expect(paramsOf(sent[1].data).closeFeeBps).toBe(25);
  });
});

describe('a creation that was sent', () => {
  it('is kept with its key until the vault is known, and is never sent twice', async () => {
    await leaveUnanswered(TradingMode.Agent);
    expect(calls()).toEqual(['approve', 'createVault']);
    const [key] = keys('made');
    expect(keyAddress(key)).toBe(agentOf(sent[1].data));
    expect(keys('agent')).toEqual([]);

    // The page is reloaded, and the leader presses Create vault once more.
    const { create } = await open();
    receipt = created;
    await create(values(TradingMode.Agent), steps);
    expect(calls()).toEqual(['approve', 'createVault']);
    expect(page.opened).toEqual([`/vault/${VAULT}/created`]);
    expect([keys('agent'), keys('made')]).toEqual([[key], []]);
  });

  it.each([TradingMode.Agent, TradingMode.Strict])(
    'is found by its vault when the wallet sped it up: that has another hash (mode %i)',
    async (mode) => {
      await leaveUnanswered(mode);
      known = false;
      const ours = madeBy(sent[1].data);
      const other = '0x5555555555555555555555555555555555555555' as const;
      const another = mode === TradingMode.Agent ? { agent: other } : { mode: TradingMode.Agent, agent: other };
      vaults.push({ ...ours, address: OTHER, leader: OTHER }, { ...ours, address: ME, ...another }, ours);
      later(11);
      const { resume } = await open();
      await resume(ME);
      expect(page.opened).toEqual([`/vault/${VAULT}/created`]);
      expect(keys('agent')).toHaveLength(mode === TradingMode.Agent ? 1 : 0);
    },
  );

  it('is given up when the network has not heard of it for ten minutes, and ends on its vault all the same', async () => {
    const { resume, making } = await leaveUnanswered(TradingMode.Strict);
    receipt = () => null;
    const waiting = resume(ME);
    await vi.waitUntil(() => making()?.halt === null);
    known = false;
    await resume(ME);
    expect(making()).toMatchObject({ waits: 'network', halt: null });

    later(11);
    await resume(ME);
    expect(making()?.halt).toEqual({ kind: 'failed', reason: 'making.lost' });
    expect(loadPending(ME)).toMatchObject([{ over: true }]);
    known = true;
    receipt = created;
    await waiting;
    // A public vault made from this page goes on with its draft here: the start (useDraftSetup) is next.
    expect(making()).toMatchObject({ vault: VAULT, at: 'start', halt: null });
    expect(page.opened).toEqual([]);
  });

  it('leaves the vault of a creation that took its place alone, and its own key where it is', async () => {
    await leaveUnanswered(TradingMode.Agent);
    const ours = madeBy(sent[1].data, VAULT_2);
    vaults.push({ ...ours, address: VAULT, agent: OTHER });
    receipt = () => created(word(9));
    const { resume } = await open();
    holdClock();
    await resume(ME);
    expect(page.opened).toEqual([]);
    expect([keys('agent').length, keys('made').length]).toEqual([0, 1]);

    vaults.push(ours);
    await pass(5_000);
    expect(page.opened).toEqual([`/vault/${VAULT_2}/created`]);
  });

  it('stays out of the way once the leader is back at the review', async () => {
    const { resume, dismiss, making } = await leaveUnanswered(TradingMode.Strict);
    const checking = resume(ME);
    dismiss();
    await checking;
    expect(making()).toBeUndefined();
  });

  it('says why it was reverted, and lets go of it and its key', async () => {
    const { create, making } = await open();
    receipt = (hash) => (sent.length < 2 ? created(hash) : mined(hash, '0x0'));
    await create(values(TradingMode.Agent), steps);
    expect(making()?.halt).toEqual({ kind: 'failed', reason: 'errors.CreationPaused' });
    expect([loadPending(ME), keys('made')]).toEqual([[], []]);
  });

  it('counts as declined when the wallet replaced it with a transaction that makes no vault', async () => {
    const { create, making } = await open();
    receipt = (hash) => mined(hash, '0x1');
    await create(values(TradingMode.Strict), steps);
    expect(making()?.halt).toEqual({ kind: 'declined' });
    expect(loadPending(ME)).toEqual([]);
  });

  it('ends on the vault in a browser that keeps nothing', async () => {
    const { create, making } = await open();
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => undefined,
    });
    await create(values(TradingMode.Agent), steps);
    expect(page.opened).toEqual([`/vault/${VAULT}/created`]);
    expect(making()?.waits).toBe('page');
  });

  it('leaves a key alone that the vault has got since', async () => {
    await leaveUnanswered(TradingMode.Agent);
    const newer = `0x${'12'.repeat(32)}`;
    kept.set(agentStorageKey(network.id, VAULT), newer);
    receipt = created;
    const { resume } = await open();
    await resume(ME);
    expect(keys('agent')).toEqual([newer]);
  });

  it('ends on the vault another tab has found, though the network does not list it here yet', async () => {
    const { resume } = await leaveUnanswered(TradingMode.Agent);
    const [pending] = loadPending(ME);
    notePending(ME, { ...pending, vault: VAULT, over: true });
    await resume(ME);
    expect(page.opened).toEqual([`/vault/${VAULT}/created`]);
  });
});

/** The createVault requests in the wallet, open until the test answers them. */
type Request = { data: Hex; yes: () => void; no: () => void; fail: (reason: string) => void };
function holdRequests(): Request[] {
  const requests: Request[] = [];
  onAsk = (data) => {
    if (!data.startsWith(CREATE)) return;
    return new Promise<void>((yes, reject) => {
      const no = () => reject(Object.assign(new Error('User rejected the request.'), { code: 4001 }));
      requests.push({ data, yes, no, fail: (reason) => reject(new Error(reason)) });
    });
  };
  return requests;
}

describe('a creation the wallet was asked for', () => {
  let requests: Request[];
  beforeEach(() => {
    holdClock();
    requests = holdRequests();
  });
  /** The wallet is asked, and the page is reloaded before it answers. */
  async function askAndReload(mode: TradingMode) {
    const { create } = await open();
    const count = requests.length;
    void create(values(mode), steps);
    await until(() => requests.length > count);
    return open();
  }

  it('leaves nothing behind when it is declined', async () => {
    const { create, making } = await open();
    const creating = create(values(TradingMode.Agent), steps);
    await until(() => requests.length === 1);
    expect([keys('made').length, loadPending(ME)[0].name]).toEqual([1, 'Desk']);
    requests[0].no();
    await until(() => making()?.halt != null);
    await creating;
    expect(making()?.halt).toEqual({ kind: 'declined' });
    expect([loadPending(ME), keys('made')]).toEqual([[], []]);
  });

  it('is let go of with its key when the network never heard of it', async () => {
    const { resume, making } = await askAndReload(TradingMode.Agent);
    receipt = () => null;
    requests[0].yes();
    await until(() => sent.length === 2);
    known = false;
    later(11);
    await resume(ME);
    expect(making()?.halt).toEqual({ kind: 'failed', reason: 'making.lost' });
    expect([loadPending(ME).map(({ over }) => over), keys('made')]).toEqual([[true], []]);
  });

  it('keeps the key of one the wallet answered with an error for as long as the creation, and no longer', async () => {
    const { create, making } = await open();
    void create(values(TradingMode.Agent), steps);
    await until(() => requests.length === 1);
    requests[0].fail('Request expired.');
    await until(() => making()?.halt != null);
    expect([loadPending(ME).map(({ over }) => over), keys('made').length]).toEqual([[true], 1]);
    later(25 * 60);
    expect([loadPending(ME), keys('made')]).toEqual([[], []]);
  });

  it('keeps the wallet from being asked for another after a reload, and ends on its vault once that is there', async () => {
    const { resume, create, making } = await askAndReload(TradingMode.Agent);
    void resume(ME);
    await until(() => making()?.halt != null);
    expect(making()).toMatchObject({ name: 'Desk', at: 'create', halt: { kind: 'asked' } });
    await create(values(TradingMode.Agent), steps);
    expect([requests.length, making()?.halt]).toEqual([1, { kind: 'asked' }]);

    // Confirmed in the wallet, which the page never hears.
    vaults.push(madeBy(requests[0].data));
    await pass(5_000);
    expect(page.opened).toEqual([`/vault/${VAULT}/created`]);
    expect(keys('agent').map(keyAddress)).toEqual([agentOf(requests[0].data)]);
  });

  it('is found before the leader is told that nothing was created', async () => {
    const { resume, startOver, create, making } = await askAndReload(TradingMode.Strict);
    await resume(ME);
    startOver();
    void create(values(TradingMode.Strict), steps);
    await until(() => requests.length === 2);
    // The first request was still there: it is confirmed, and the second declined as a duplicate.
    vaults.push(madeBy(requests[0].data));
    requests[1].no();
    await until(() => page.opened.length > 0);
    expect(page.opened).toEqual([`/vault/${VAULT}/created`]);
    expect(making()?.halt).toBeNull();
  });

  it('may have been sent when the wallet answers with an error', async () => {
    const { create, making } = await open();
    void create(values(TradingMode.Agent), steps);
    await until(() => requests.length === 1);
    requests[0].fail('Request expired.');
    await until(() => making()?.halt != null);
    expect(making()?.halt).toMatchObject({ kind: 'error' });

    // The wallet may be asked again, and what it was asked for before is looked for all the same.
    void create(values(TradingMode.Agent), steps);
    await until(() => requests.length === 2);
    vaults.push(madeBy(requests[0].data));
    await pass(5_000);
    expect(page.opened).toEqual([`/vault/${VAULT}/created`]);
    expect(keys('agent').map(keyAddress)).toEqual([agentOf(requests[0].data)]);
  });

  it('is not repeated while nobody can say whether it made the vault', async () => {
    const { resume, startOver, create, making } = await askAndReload(TradingMode.Strict);
    isListed = false;
    await resume(ME);
    expect(making()?.halt).toEqual({ kind: 'asked' });
    startOver();
    await create(values(TradingMode.Strict), steps);
    expect(making()?.halt).toEqual({ kind: 'unchecked' });
    expect(requests).toHaveLength(1);
  });

  it('may have made the vault when the leader declines an earlier step of the next one', async () => {
    const { resume, startOver, create, making } = await askAndReload(TradingMode.Strict);
    await resume(ME);
    startOver();
    onAsk = () => {
      isListed = false;
      throw Object.assign(new Error('User rejected the request.'), { code: 4001 });
    };
    await create(values(TradingMode.Strict), steps);
    expect(making()).toMatchObject({ at: 'approve', halt: { kind: 'unchecked' } });
  });

  it.each([TradingMode.Agent, TradingMode.Strict])('has a vault and a key of its own (mode %i)', async (mode) => {
    const { resume, startOver, create, making } = await askAndReload(mode);
    await resume(ME);
    startOver();
    void create(values(mode), steps);
    await until(() => requests.length === 2);
    vaults.push(madeBy(requests[1].data, VAULT_2), madeBy(requests[0].data));
    await pass(5_000);
    // A public vault made from this page stays on it for its start; any other vault's page opens.
    const here = making();
    const [first = `/vault/${here?.vault}/created`] = page.opened;
    if (mode === TradingMode.Strict) expect(here).toMatchObject({ at: 'start', halt: null });

    // The other one has its turn on the next visit.
    const { resume: next } = await open();
    expect(await next(ME)).toBe(true);
    expect([first, ...page.opened].sort()).toEqual([VAULT, VAULT_2].map((vault) => `/vault/${vault}/created`));
    const { resume: last } = await open();
    expect(await last(ME)).toBe(false);

    if (mode === TradingMode.Strict) return;
    expect(first).toBe(`/vault/${VAULT_2}/created`);
    const keyOf = (vault: Hex) => keyAddress(kept.get(agentStorageKey(network.id, vault))!);
    expect([keyOf(VAULT), keyOf(VAULT_2)]).toEqual(requests.map(({ data }) => agentOf(data)));
  });

  it('is still open when a vault turns up that an earlier one can have made', async () => {
    const { resume, startOver, create } = await askAndReload(TradingMode.Strict);
    await resume(ME);
    startOver();
    void create(values(TradingMode.Strict), steps);
    await until(() => requests.length === 2);
    vaults.push(madeBy(requests[0].data));
    await pass(5_000);
    expect(page.opened).toEqual([`/vault/${VAULT}/created`]);

    const { create: again, making } = await open();
    await again(values(TradingMode.Strict), steps);
    expect([requests.length, making()?.halt]).toEqual([2, { kind: 'asked' }]);
  });

  it('is looked for again when the vault it was given turns out to be the next one’s', async () => {
    const { resume, startOver, create } = await askAndReload(TradingMode.Strict);
    await resume(ME);
    startOver();
    void create(values(TradingMode.Strict), steps);
    await until(() => requests.length === 2);
    vaults.push(madeBy(requests[1].data));
    await pass(5_000);
    // The wallet says only now that it has sent this one, and the receipt names its vault.
    requests[1].yes();
    await pass(1_000);

    vaults.push(madeBy(requests[0].data, VAULT_2));
    const opened: string[] = [];
    for (let visit = 0; visit < 3; visit++) {
      const { resume: next } = await open();
      await next(ME);
      opened.push(...page.opened);
    }
    expect(opened.sort()).toEqual([VAULT, VAULT_2].map((vault) => `/vault/${vault}/created`));
  });

  it('is judged by its own answer when the wallet answers two at once', async () => {
    const { create, startOver } = await open();
    void create(values(TradingMode.Agent), steps);
    await until(() => requests.length === 1);
    startOver();
    void create(values(TradingMode.Agent), steps);
    await until(() => requests.length === 2);
    requests[0].fail('Internal JSON-RPC error.');
    requests[1].no();
    await pass(1_000);
    expect(loadPending(ME)).toMatchObject([{ agent: agentOf(requests[0].data), over: true }]);
    expect(keys('made').map(keyAddress)).toEqual([agentOf(requests[0].data)]);
  });

  it('has ten minutes from when it was sent, however long the wallet was open', async () => {
    const { create } = await open();
    void create(values(TradingMode.Strict), steps);
    await until(() => requests.length === 1);
    later(11);
    receipt = (hash) => (sent.length < 2 ? created(hash) : null);
    requests[0].yes();
    await until(() => loadPending(ME)[0].hash !== undefined);
    known = false;
    const { resume, making } = await open();
    void resume(ME);
    await until(() => making() !== undefined);
    expect(making()).toMatchObject({ waits: 'network', halt: null });
  });

  it.each(['yes', 'no'] as const)('goes on when the page that asked hears the answer: %s', async (answer) => {
    const { resume, making } = await askAndReload(TradingMode.Strict);
    await resume(ME);
    receipt = (hash) => (sent.length < 2 ? created(hash) : null);
    requests[0][answer]();
    await pass(5_000);
    if (answer === 'yes') expect(making()).toMatchObject({ waits: 'network', halt: null });
    else expect(making()?.halt).toEqual({ kind: 'declined' });
  });

  it.each(['during the approval', 'right before this one'])(
    'gives way to one another tab has sent %s',
    async (when) => {
      const other: PendingCreation = { name: 'Other desk', agent: null, before: 1, at: Date.now(), hash: word(7) };
      const { create, making } = await open();
      if (when === 'during the approval') onAsk = () => keepPending(ME, other);
      else onCount = () => loadPending(ME).length || keepPending(ME, other);
      await create(values(TradingMode.Strict), steps);
      expect(calls()).toEqual(['approve']);
      expect(making()).toMatchObject({ name: 'Other desk', steps: ['create'], vault: VAULT });
    },
  );

  it('of another wallet is left alone by the look for this one’s', async () => {
    const { resume, making, pick } = await open();
    const now = Date.now();
    // The leader has said that nothing is left of this one, and its vault is looked for all the same.
    keepPending(ME, { name: 'Desk', agent: null, before: 1, at: now - 1, over: true });
    keepPending(OTHER, { name: 'Other desk', agent: null, before: 1, at: now });
    expect(await resume(ME)).toBe(false);
    pick(OTHER);
    await resume(OTHER);
    await pass(9_000);
    expect(making()).toMatchObject({ from: OTHER, name: 'Other desk', halt: { kind: 'asked' } });
    expect(loadPending(OTHER)).toHaveLength(1);
  });

  it('is forgotten after a day', async () => {
    const { resume, making } = await askAndReload(TradingMode.Strict);
    later(24 * 60);
    expect(await resume(ME)).toBe(false);
    expect(making()).toBeUndefined();
  });
});

describe('the keys made here', () => {
  it('are swept when the page opens: a day old, or of a creation whose vault has its key', async () => {
    const stale = madeAgo(MADE_KEEP_MS);
    const fresh = madeAgo(MADE_KEEP_MS - 60_000);
    const taken = madeAgo(0);
    const left = madeAgo(0);
    const asked = { name: 'Desk', before: 1, at: Date.now() - 60_000, over: true };
    keepPending(ME, { ...asked, agent: taken.address, vault: VAULT });
    keepPending(ME, { ...asked, agent: left.address, vault: VAULT_2 });
    kept.set(agentStorageKey(network.id, VAULT), taken.privateKey);
    vaults.push({ address: VAULT, leader: ME, name: 'Desk', mode: TradingMode.Agent, agent: taken.address });
    const { resume } = await open();
    await resume(ME);
    // The key made for VAULT_2 waits for its page to claim it; the stale one and the taken one are gone.
    expect(keys('made').sort()).toEqual([fresh.privateKey, left.privateKey].sort());
    expect(keys('made')).not.toContain(stale.privateKey);
    expect(keys('agent')).toEqual([taken.privateKey]);
  });
});

describe('a wallet without an answer', () => {
  /** Holds the answer to the transaction after so many. */
  function holdAnswer(after: number) {
    holdClock();
    let answer: (() => void) | undefined;
    onAsk = () => (sent.length === after ? new Promise<void>((resolve) => (answer = resolve)) : undefined);
    return { isAsked: () => answer !== undefined, answer: () => answer?.() };
  }

  it.each(steps)('is named after two minutes, and its answer still counts (%s)', async (at) => {
    const { create, making } = await open();
    onActivate = () => undefined;
    const held = holdAnswer(steps.indexOf(at));
    void create(values(TradingMode.Agent), steps);
    await until(held.isAsked);
    await pass(120_000);
    expect(making()).toMatchObject({ at, vault: at === 'activate' ? VAULT : null, halt: { kind: 'asked' } });
    held.answer();
    await until(() => page.opened.length > 0);
    expect(sent).toHaveLength(steps.length);
  });

  it('lets the leader go back to the review, and nothing follows a late answer', async () => {
    const { create, startOver, making } = await open();
    const held = holdAnswer(0);
    void create(values(TradingMode.Strict), steps);
    await until(held.isAsked);
    await pass(120_000);
    startOver();
    held.answer();
    await pass(5_000);
    expect([making(), calls()]).toEqual([undefined, ['approve']]);
  });
});

describe('the last signature of an API vault', () => {
  it('is asked for once the deposit is there', async () => {
    const { create } = await open();
    onActivate = () => undefined;
    await create(values(TradingMode.Agent), steps);
    expect(sent.map(({ data }) => data === ACTIVATE)).toEqual([false, false, true]);
    expect(page.opened).toEqual([`/vault/${VAULT}/created`]);
  });

  it('is left to the vault’s own page after a reload, where the leader is taken once', async () => {
    const first = await open();
    onActivate = () => page.close.forEach((close) => close());
    await first.create(values(TradingMode.Agent), steps);
    expect(calls()).toEqual(['approve', 'createVault']);
    expect(page.opened).toEqual([]);
    expect(keys('agent')).toHaveLength(1);
    expect(loadPending(ME)[0].vault).toBe(VAULT);

    vaults.push(madeBy(sent[1].data));
    // Somebody's deposit has activated it, and the leader has not seen the vault yet.
    isActivated = true;
    const second = await open();
    expect(await second.resume(ME)).toBe(true);
    expect(page.opened).toEqual([`/vault/${VAULT}/created`]);
    const again = await open();
    expect(await again.resume(ME)).toBe(false);
    expect(page.opened).toEqual([]);
  });

  it('can be repeated or left when the network does not answer, and then ends once', async () => {
    const { create, activate, making } = await open();
    onActivate = () => undefined;
    let isMined = false;
    receipt = (hash) => (sent.length < 3 || isMined ? created(hash) : null);
    holdClock();
    void create(values(TradingMode.Agent), steps);
    await until(() => sent.length === 3);
    await pass(120_000);
    expect(making()).toMatchObject({ at: 'activate', vault: VAULT, halt: { kind: 'unsure', hash: word(3) } });

    const again = activate(VAULT);
    await until(() => sent.length === 4);
    isMined = true;
    await pass(5_000);
    await again;
    expect(page.opened).toEqual([`/vault/${VAULT}/created`]);
  });
});

it('asks for nothing more once the leader has left the page', async () => {
  const { create } = await open();
  receipt = (hash) => {
    page.close.forEach((close) => close());
    return created(hash);
  };
  await create(values(TradingMode.Strict), steps);
  expect(calls()).toEqual(['approve']);
});

it('asks nothing of another account of the wallet', async () => {
  const { create, making, pick } = await open();
  receipt = (hash) => {
    pick(OTHER);
    return created(hash);
  };
  await create(values(TradingMode.Strict), steps);
  expect(calls()).toEqual(['approve']);
  expect(making()?.halt).toEqual({ kind: 'failed', reason: 'making.switched' });
});

describe('the transitions', () => {
  const making: Making = {
    from: ME,
    name: 'Desk',
    steps,
    at: 'approve',
    waits: 'wallet',
    halt: { kind: 'declined' },
    vault: null,
    batches: [],
  };

  it('change nothing while no creation is on the screen, but a new one or one from before', () => {
    expect(transition(null, { type: 'step', at: 'create' })).toBeNull();
    expect(transition(null, { type: 'halt', halt: { kind: 'asked' } })).toBeNull();
    expect(transition(null, { type: 'show', from: ME, name: 'Desk', agent: true })).toMatchObject({
      steps: ['create', 'activate'],
      at: 'create',
      waits: 'network',
    });
  });

  it('keep the list of a creation already on the screen, and clear a halt when going on', () => {
    expect(transition(making, { type: 'show', from: ME, name: 'Desk', agent: false })).toBe(making);
    expect(transition(making, { type: 'step', at: 'create' })).toMatchObject({ at: 'create', halt: null });
    expect(transition(making, { type: 'sent' })).toMatchObject({ at: 'approve', waits: 'network', halt: null });
    expect(transition(making, { type: 'draft', vault: VAULT, batches: 0 })).toMatchObject({
      at: 'start',
      vault: VAULT,
    });
    expect(transition(making, { type: 'draft', vault: VAULT, batches: 2 })).toMatchObject({ at: 'markets' });
    expect(transition(making, { type: 'close' })).toBeNull();
  });
});
