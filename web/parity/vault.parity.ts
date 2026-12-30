/**
 * Parity: the numbers and states the vault page shows are what the contracts then do.
 *
 * Each case reads a vault on the local devnet the way the page does (`parseVaultDetails`, `localAccountView`), runs
 * the page's own functions (lib/vaults/quotes.ts, lib/vaults/math.ts) to get what the page would show, then sends the
 * transaction and compares with what the contract did (its events and state).
 *
 * Needs the devnet with fixed prices: `FOLLOW_PRICES=0 ./scripts/devnet.sh`, then `npm run parity:local`.
 */
import {
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  http,
  maxUint256,
  parseAbi,
  parseEther,
  parseEventLogs,
  type Address,
  type Hex,
  zeroAddress,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { beforeAll, describe, expect, it } from 'vitest';

import { WITHDRAW_BAND_DEFAULT_BPS } from '@/lib/config/constants';
import { deployments, openVaultAbi, localCoreAbi, vaultFactoryAbi } from '@/lib/contracts';
import { localAccountView } from '@/lib/hyperliquid/localAccount';
import { parseVaultDetails, vaultDetailContracts } from '@/lib/vaults/details';
import { depositQuote, leaderWithdrawCap, pastDrawdownLimit, sharesValue } from '@/lib/vaults/math';
import { depositCapFor, payoutCash, withdrawalStage, withdrawQuoteFor } from '@/lib/vaults/quotes';

const RPC = process.env.RPC_URL ?? 'http://127.0.0.1:8545';
const dep = deployments[31337];
const USDC: Address = '0xb88339CB7199b77E23DB6E890353E22632Ba630f';
const BTC = 0;
const usdc = parseAbi([
  'function approve(address,uint256) returns (bool)',
  'function balanceOf(address) view returns (uint256)',
  'function mint(address,uint256)',
]);
// anvil's well-known test keys: local devnet only.
const keys = {
  admin: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  leader: '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
  alice: '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
  bob: '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6',
  agent: '0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a',
} as const;
type Who = keyof typeof keys;
const acct = Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, privateKeyToAccount(v as Hex)])) as Record<
  Who,
  ReturnType<typeof privateKeyToAccount>
>;
const chain = {
  id: 31337,
  name: 'local',
  nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 },
  rpcUrls: { default: { http: [RPC] } },
} as const;
const pub = createPublicClient({ chain, transport: http(RPC) });
const wallet = (who: Who) => createWalletClient({ account: acct[who], chain, transport: http(RPC) });

const mine = (n = 1) => pub.request({ method: 'anvil_mine' as never, params: [`0x${n.toString(16)}`] as never });
const wait = async (seconds: number) => {
  await pub.request({ method: 'evm_increaseTime' as never, params: [`0x${seconds.toString(16)}`] as never });
  await mine(1);
};
const now = async () => Number((await pub.getBlock()).timestamp);

async function send(
  who: Who,
  address: Address,
  abi: readonly unknown[],
  functionName: string,
  args: unknown[] = [],
  value?: bigint,
) {
  const hash = await wallet(who).writeContract({ address, abi, functionName, args, value, gas: 5_000_000n } as never);
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error(`${functionName} reverted`);
  return receipt;
}
/** Whether a call would go through now, and its revert name otherwise. */
async function tryCall(who: Who, address: Address, functionName: string, args: unknown[] = []) {
  try {
    await pub.simulateContract({ account: acct[who], address, abi: openVaultAbi, functionName, args } as never);
    return { ok: true as const, error: '' };
  } catch (error) {
    const name = (error as { cause?: { data?: { errorName?: string } } }).cause?.data?.errorName ?? 'reverted';
    return { ok: false as const, error: name };
  }
}

/** What the page reads about a vault and the HyperCore account behind it. */
async function pageView(vault: Address) {
  // The same reads and parser as the page (wagmi returns each as {status, result}).
  const reads = await Promise.all(
    vaultDetailContracts(vault).map((call) =>
      pub.readContract(call as never).then(
        (result) => ({ status: 'success' as const, result }),
        (error: unknown) => ({ status: 'failure' as const, error }),
      ),
    ),
  );
  const details = parseVaultDetails(reads);
  if (!details) throw new Error('vault not readable');
  const [view, orders] = await Promise.all([
    pub.readContract({ address: dep.localCore!, abi: localCoreAbi, functionName: 'account', args: [vault] }),
    pub.readContract({ address: dep.localCore!, abi: localCoreAbi, functionName: 'openOrdersOf', args: [vault] }),
  ]);
  return { details, core: localAccountView(view, orders) };
}
/** The platform's tunables (minimum deposit or withdrawal, taker fee, …) as every vault reads them. */
const tunables = () => pub.readContract({ address: dep.factory, abi: vaultFactoryAbi, functionName: 'tunables' });
const vaultRead = <T>(vault: Address, functionName: string, args: unknown[] = []) =>
  pub.readContract({ address: vault, abi: openVaultAbi, functionName, args } as never) as Promise<T>;

async function createVault(overrides: Record<string, unknown> = {}): Promise<Address> {
  const params = {
    name: 'Parity',
    symbol: 'hvPAR',
    mode: 0,
    performanceFeeBps: 2000,
    entryFeeBps: 0,
    closeFeeBps: 5,
    minLeaderShareBps: 0,
    maxDrawdownBps: 2500,
    priceBandBps: 100,
    maxOrderNotionalBps: 5000,
    initialAgent: acct.agent.address,
    markets: [],
    lockupSeconds: 0,
    liquidityBufferBps: 0,
    ...overrides,
  };
  const fee = await pub.readContract({ address: dep.factory, abi: vaultFactoryAbi, functionName: 'creationFee' });
  const receipt = await send(
    'leader',
    dep.factory,
    vaultFactoryAbi,
    'createVault',
    [params, 1000n * 10n ** 6n],
    fee + parseEther('0.05'),
  );
  const vault = parseEventLogs({ abi: vaultFactoryAbi, logs: receipt.logs, eventName: 'VaultCreated' })[0].args
    .vault as Address;
  for (const who of ['alice', 'bob', 'leader'] as const) await send(who, USDC, usdc, 'approve', [vault, maxUint256]);
  await mine(2);
  return vault;
}

/** A market buy of `usd` notional of BTC by the vault's API key. */
async function openBtcLong(vault: Address, usd: number) {
  const [, szDecimals, , px] = (await pub.readContract({
    address: dep.localCore!,
    abi: localCoreAbi,
    functionName: 'perps',
    args: [BTC],
  })) as unknown as [string, number, number, bigint];
  const human = Number(px) / 10 ** (6 - szDecimals);
  const step = 10n ** BigInt(8 - szDecimals);
  const sz = (BigInt(Math.floor((usd / human) * 1e8)) / step) * step;
  const limitPx = BigInt(Math.round(human * 1.01 * 10 ** (6 - szDecimals))) * 10n ** BigInt(2 + szDecimals);
  const order = {
    account: vault,
    asset: BTC,
    isBuy: true,
    limitPx,
    sz,
    reduceOnly: false,
    tif: 3,
    builder: '0x0000000000000000000000000000000000000000' as Address,
    builderFee: 0n,
    nonce: BigInt(Date.now()) * 1000n + BigInt(Math.floor(Math.random() * 1000)),
  };
  const digest = await pub.readContract({
    address: dep.localCore!,
    abi: localCoreAbi,
    functionName: 'agentOrderDigest',
    args: [order],
  });
  const signature = await acct.agent.signMessage({ message: { raw: digest } });
  await send('admin', dep.localCore!, localCoreAbi, 'placeAgentOrderV2', [order, signature]);
  await mine(1);
}

/** Moves BTC's price by `factor` (the devnet does not follow mainnet while these tests run). */
async function moveBtc(factor: number) {
  const [, , , px] = (await pub.readContract({
    address: dep.localCore!,
    abi: localCoreAbi,
    functionName: 'perps',
    args: [BTC],
  })) as unknown as [string, number, number, bigint];
  const next = BigInt(Math.round(Number(px) * factor));
  await send('admin', dep.localCore!, localCoreAbi, 'setPrices', [[BTC], [next]]);
  await mine(1);
}

function events(logs: readonly { address: Address; data: Hex; topics: readonly Hex[] }[], vault: Address) {
  return logs
    .filter((log) => log.address.toLowerCase() === vault.toLowerCase())
    .flatMap((log) => {
      try {
        return [decodeEventLog({ abi: openVaultAbi, data: log.data, topics: log.topics as [Hex, ...Hex[]] })];
      } catch {
        return [];
      }
    });
}

beforeAll(async () => {
  for (const who of ['leader', 'alice', 'bob'] as const) {
    await pub.request({
      method: 'anvil_setBalance' as never,
      params: [acct[who].address, `0x${parseEther('1000').toString(16)}`] as never,
    });
    await send('admin', USDC, usdc, 'mint', [acct[who].address, 1_000_000n * 10n ** 6n]);
  }
  await send('leader', USDC, usdc, 'approve', [dep.factory, maxUint256]);
}, 120_000);

describe('deposits', () => {
  it('the shares quoted before the first deposit are the shares minted (activation on the way)', async () => {
    const vault = await createVault({ entryFeeBps: 50 });
    const { details } = await pageView(vault);
    expect(details.state.activated).toBe(false);
    const assets = 2500n * 10n ** 6n;
    const quoted = depositQuote({
      assets,
      price: details.sharePrice ?? 0n,
      supply: details.state.totalSupply,
      entryFeeBps: details.entryFeeBps,
      platformEntryFeePpm: details.platformEntryFeePpm,
    }).shares;
    const receipt = await send('alice', vault, openVaultAbi, 'deposit', [assets, maxUint256]);
    const minted = events(receipt.logs, vault).find((e) => e.eventName === 'Deposited');
    expect(minted?.eventName).toBe('Deposited');
    expect((minted?.args as { shares: bigint }).shares).toBe(quoted);
  });

  it('the deposit cap is exactly what the contract accepts', async () => {
    const vault = await createVault({ minLeaderShareBps: 1000, entryFeeBps: 50 });
    await send('bob', vault, openVaultAbi, 'deposit', [1000n * 10n ** 6n, maxUint256]);
    const { details } = await pageView(vault);
    const leaderShares = await vaultRead<bigint>(vault, 'balanceOf', [acct.leader.address]);
    const cap = depositCapFor(details, leaderShares, false);
    expect(cap).not.toBeNull();
    expect((await tryCall('alice', vault, 'deposit', [cap, maxUint256])).ok).toBe(true);
    expect((await tryCall('alice', vault, 'deposit', [cap! + 10n ** 6n, maxUint256])).error).toBe('LeaderShareTooLow');
  });
});

describe('withdrawals', () => {
  /** The page's quote for `shares` from what it reads, then the withdrawal itself: its Withdrawn event and id. */
  async function quoteAndWithdraw(vault: Address, shares: bigint, markets: number[]) {
    const { details, core } = await pageView(vault);
    const quote = withdrawQuoteFor({
      shares,
      entryPrice: await vaultRead<bigint>(vault, 'entryPrice', [acct.alice.address]),
      isLeader: false,
      price: (await vaultRead<readonly [bigint, bigint]>(vault, 'quotePrices'))[1],
      details,
      core,
      maxSlippageBps: WITHDRAW_BAND_DEFAULT_BPS,
      takerFeeBps: (await tunables()).takerFeeBps,
    });
    const receipt = await send('alice', vault, openVaultAbi, 'withdraw', [
      shares,
      0n,
      WITHDRAW_BAND_DEFAULT_BPS,
      markets,
    ]);
    const made = events(receipt.logs, vault).find((e) => e.eventName === 'Withdrawn')?.args as {
      id: bigint;
      shares: bigint;
      assets: bigint;
      closeFee: bigint;
      closeNotional: bigint;
    };
    return { quote, made };
  }

  /** What the page shows for withdrawal `id` now, and whether one more processWithdrawal pays it (on a copy). */
  async function stageAndOutcome(vault: Address, id: bigint) {
    const row = await vaultRead<{
      paid: boolean;
      resolved: boolean;
      sentBlock: bigint;
      cumAssets: bigint;
      closeDen: bigint;
    }>(vault, 'withdrawal', [id]);
    const cash = payoutCash(
      await pub.readContract({ address: USDC, abi: usdc, functionName: 'balanceOf', args: [vault] }),
      await vaultRead<bigint>(vault, 'totalUnclaimed'),
    );
    const owedThrough = row.cumAssets - (await vaultRead<bigint>(vault, 'cumPaid'));
    const stage = withdrawalStage({
      withdrawal: { closes: row.closeDen !== 0n, sentBlock: row.sentBlock, resolved: row.resolved },
      cash,
      owedThrough,
    });
    const snapshot = await pub.request({ method: 'evm_snapshot' as never });
    await send('bob', vault, openVaultAbi, 'processWithdrawal', [id]);
    const paid = (await vaultRead<{ paid: boolean }>(vault, 'withdrawal', [id])).paid;
    await pub.request({ method: 'evm_revert' as never, params: [snapshot] as never });
    return { stage, paid };
  }

  it('a small withdrawal: the quote is the amount fixed, nothing closed, and the payout stage is right', async () => {
    const vault = await createVault();
    await send('alice', vault, openVaultAbi, 'deposit', [5000n * 10n ** 6n, maxUint256]);
    await mine(2);
    await openBtcLong(vault, 2000);

    const shares = (await vaultRead<bigint>(vault, 'balanceOf', [acct.alice.address])) / 20n;
    const { quote, made } = await quoteAndWithdraw(vault, shares, []);
    expect(quote.closes).toBe(false);
    expect(made.closeNotional).toBe(0n);
    expect(made.assets).toBe(quote.assets);

    // Its USDC is on HyperCore: the page says it is on its way, and a call now would not pay it yet.
    const before = await stageAndOutcome(vault, made.id);
    expect(before.stage === 'ready').toBe(before.paid);
    await mine(2); // the USDC lands
    const after = await stageAndOutcome(vault, made.id);
    expect(after.stage).toBe('ready');
    expect(after.paid).toBe(true);
  });

  it('after a gain: the performance fee the page quotes is the one the contract takes from the withdrawer', async () => {
    const vault = await createVault();
    await send('alice', vault, openVaultAbi, 'deposit', [5000n * 10n ** 6n, maxUint256]);
    await mine(2);
    await openBtcLong(vault, 4000);
    await moveBtc(1.1);

    const shares = (await vaultRead<bigint>(vault, 'balanceOf', [acct.alice.address])) / 20n;
    const { quote, made } = await quoteAndWithdraw(vault, shares, []);
    expect(quote.performanceFee).toBeGreaterThan(0n);
    expect(made.assets).toBe(quote.assets);
    expect(made.shares).toBe(shares - quote.feeShares);
  });

  it('strict mode: one setTrader, then the key places orders with no leader signature, and can do nothing else', async () => {
    const vault = await createVault({ mode: 1, markets: [BTC], initialAgent: zeroAddress });
    await send('alice', vault, openVaultAbi, 'deposit', [2000n * 10n ** 6n, maxUint256]);
    await mine(2);
    const key = privateKeyToAccount(generatePrivateKey());
    const expiry = BigInt((await now()) + 86_400);
    await send('leader', vault, openVaultAbi, 'setTrader', [key.address, expiry], parseEther('0.02'));
    expect(await pub.getBalance({ address: key.address })).toBe(parseEther('0.02'));

    // The page's order: a small BTC IOC inside the band, signed by the key alone and paid from its own HYPE.
    const [, szDecimals, , px] = (await pub.readContract({
      address: dep.localCore!,
      abi: localCoreAbi,
      functionName: 'perps',
      args: [BTC],
    })) as unknown as [string, number, number, bigint];
    const human = Number(px) / 10 ** (6 - szDecimals);
    const limitPx = BigInt(Math.round(human * 1.005)) * 10n ** 8n;
    const sz = 10n ** BigInt(8 - szDecimals) * 2n;
    const keyWallet = createWalletClient({ account: key, chain, transport: http(RPC) });
    const hash = await keyWallet.writeContract({
      address: vault,
      abi: openVaultAbi,
      functionName: 'placeOrder',
      args: [BTC, true, limitPx, sz, false, 3, 1n],
    });
    const receipt = await pub.waitForTransactionReceipt({ hash });
    expect(receipt.status).toBe('success');
    expect(events(receipt.logs, vault).some((e) => e.eventName === 'OrderPlaced')).toBe(true);
    // What the bar shows: the order's gas is far below Hyperliquid's fee on it.
    expect(receipt.gasUsed).toBeLessThan(450_000n);

    for (const [functionName, args] of [
      ['setTrader', [key.address, expiry]],
      ['deployToCore', []],
      ['addPerpDex', [1]],
    ] as const) {
      await expect(
        pub.simulateContract({ account: key, address: vault, abi: openVaultAbi, functionName, args } as never),
      ).rejects.toThrow();
    }
  });

  it('over 10% of the vault: the page says it closes, and the close fee is the one charged', async () => {
    const vault = await createVault();
    await send('alice', vault, openVaultAbi, 'deposit', [5000n * 10n ** 6n, maxUint256]);
    await mine(2);
    await openBtcLong(vault, 3000);

    const shares = (await vaultRead<bigint>(vault, 'balanceOf', [acct.alice.address])) / 4n;
    const { quote, made } = await quoteAndWithdraw(vault, shares, [BTC]);
    expect(quote.closes).toBe(true);
    expect(made.closeNotional).toBe(quote.closedNotional);
    expect(made.closeFee).toBe(quote.closeCharge);
    expect(made.assets).toBe(quote.assets);
    const { stage, paid } = await stageAndOutcome(vault, made.id);
    expect(stage === 'ready').toBe(paid);
  });

  it('withdrawals split under 10% each still close once the day adds up past 10%, on the page as in the contract', async () => {
    const vault = await createVault();
    await send('alice', vault, openVaultAbi, 'deposit', [5000n * 10n ** 6n, maxUint256]);
    await mine(2);
    await openBtcLong(vault, 1000);
    const balance = await vaultRead<bigint>(vault, 'balanceOf', [acct.alice.address]);

    for (const [i, expectClose] of [
      [0, false],
      [1, true],
    ] as const) {
      const { quote, made } = await quoteAndWithdraw(vault, (balance * 7n) / 100n, [BTC]); // ~6% of the vault
      expect(quote.closes, `withdrawal ${i}`).toBe(expectClose);
      expect(made.closeNotional > 0n, `withdrawal ${i}`).toBe(expectClose);
      await mine(2);
    }
  });

  it('the lock-up the page shows is the one the contract enforces', async () => {
    const vault = await createVault({ lockupSeconds: 3600 });
    await send('alice', vault, openVaultAbi, 'deposit', [500n * 10n ** 6n, maxUint256]);
    const { details } = await pageView(vault);
    expect(details.lockupSeconds).toBe(3600);
    const until = Number(await vaultRead<bigint>(vault, 'lockedUntil', [acct.alice.address]));
    const shares = await vaultRead<bigint>(vault, 'balanceOf', [acct.alice.address]);
    expect((await tryCall('alice', vault, 'withdraw', [shares, 0n, WITHDRAW_BAND_DEFAULT_BPS, []])).error).toBe(
      'SharesLocked',
    );
    await wait(until - (await now()));
    expect((await tryCall('alice', vault, 'withdraw', [shares, 0n, WITHDRAW_BAND_DEFAULT_BPS, []])).ok).toBe(true);
  });

  it('the leader withdrawal cap is exactly what the contract lets the leader take', async () => {
    const vault = await createVault({ minLeaderShareBps: 1000 });
    await send('alice', vault, openVaultAbi, 'deposit', [3000n * 10n ** 6n, maxUint256]);
    await mine(2);
    const { details } = await pageView(vault);
    const leaderShares = await vaultRead<bigint>(vault, 'balanceOf', [acct.leader.address]);
    const cap = leaderWithdrawCap({
      leaderShares,
      supply: details.state.totalSupply,
      minShareBps: details.minLeaderShareBps,
      stopped: details.state.emergency,
    });
    expect(cap).not.toBeNull();
    expect((await tryCall('leader', vault, 'withdraw', [cap, 0n, WITHDRAW_BAND_DEFAULT_BPS, []])).ok).toBe(true);
    expect(
      (await tryCall('leader', vault, 'withdraw', [cap! + 10n ** 15n, 0n, WITHDRAW_BAND_DEFAULT_BPS, []])).error,
    ).toBe('LeaderShareTooLow');
  });
});

describe('safety', () => {
  it('the drawdown limit: the page lets anyone stop the vault exactly when the contract does', async () => {
    const vault = await createVault({ maxDrawdownBps: 1000 });
    await send('alice', vault, openVaultAbi, 'deposit', [5000n * 10n ** 6n, maxUint256]);
    await mine(2);
    await mine(2);
    await openBtcLong(vault, 15_000);

    for (const factor of [0.98, 0.9]) {
      await moveBtc(factor);
      const { details } = await pageView(vault);
      const shown = pastDrawdownLimit({
        price: details.sharePrice ?? 0n,
        checkpointPrice: await vaultRead<bigint>(vault, 'checkpointPrice'),
        peakPrice: await vaultRead<bigint>(vault, 'peakPrice'),
        maxDrawdownBps: details.maxDrawdownBps,
      });
      const contract = await tryCall('bob', vault, 'triggerEmergency', [0n]);
      expect(contract.ok, `BTC ×${factor}`).toBe(shown);
    }
  });

  it('share value on the page is the contract’s NAV share', async () => {
    const vault = await createVault();
    await send('alice', vault, openVaultAbi, 'deposit', [1234n * 10n ** 6n, maxUint256]);
    await mine(2);
    const { details } = await pageView(vault);
    const shares = await vaultRead<bigint>(vault, 'balanceOf', [acct.alice.address]);
    const nav = details.netAssets ?? 0n;
    const fair = (nav * shares) / details.state.totalSupply;
    const shown = sharesValue(shares, details.sharePrice ?? 0n);
    expect(fair - shown <= 1n && shown - fair <= 1n).toBe(true);
  });
});
