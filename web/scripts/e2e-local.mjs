// End-to-end check against a local devnet (scripts/devnet.sh): a vault's whole life as on production, with every
// figure the site shows compared to what the contracts do. Run: node scripts/e2e-local.mjs
import { readFileSync } from 'node:fs';

import {
  createPublicClient,
  createWalletClient,
  decodeErrorResult,
  decodeEventLog,
  encodeFunctionData,
  http,
  maxUint256,
  parseAbi,
  parseEther,
  parseEventLogs,
  parseSignature,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const RPC = process.env.RPC_URL ?? 'http://127.0.0.1:8545';
const src = readFileSync(new URL('../lib/contracts/generated/abis.ts', import.meta.url), 'utf8');
const abi = (name) => {
  const s = src.indexOf('[', src.indexOf(`export const ${name}`));
  return JSON.parse(src.slice(s, src.indexOf('] as const', s) + 1));
};
const vaultAbi = abi('openVaultAbi'),
  factoryAbi = abi('vaultFactoryAbi'),
  coreAbi = abi('localCoreAbi');
const accFactoryAbi = abi('vaultAccountFactoryAbi'),
  accAbi = abi('vaultAccountAbi');
const dep = JSON.parse(readFileSync(new URL('../../contracts/deployments/31337.json', import.meta.url), 'utf8'));
const USDC = '0xb88339CB7199b77E23DB6E890353E22632Ba630f';
const permitAbi = parseAbi([
  'function name() view returns (string)',
  'function version() view returns (string)',
  'function nonces(address) view returns (uint256)',
]);
const erc20 = parseAbi([
  'function approve(address,uint256) returns (bool)',
  'function balanceOf(address) view returns (uint256)',
  'function mint(address,uint256)',
]);
const keys = {
  admin: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  leader: '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
  alice: '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
  bob: '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6',
  agent: '0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a',
  anyone: '0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba',
};
const acct = Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, privateKeyToAccount(v)]));
const pub = createPublicClient({ transport: http(RPC) });
const wallet = (who) =>
  createWalletClient({
    account: acct[who],
    transport: http(RPC),
    chain: {
      id: 31337,
      name: 'local',
      nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 },
      rpcUrls: { default: { http: [RPC] } },
    },
  });

let failures = 0;
const ok = (cond, label, detail = '') => {
  console.log(`${cond ? '  ✓' : '  ✗'} ${label}${detail ? `  (${detail})` : ''}`);
  if (!cond) failures++;
};
const near = (a, b, bps = 5n) => {
  const d = a > b ? a - b : b - a;
  return d * 10_000n <= (b > 0n ? b : 1n) * bps;
};
const $ = (v) => `$${(Number(v) / 1e6).toFixed(2)}`;
const mine = (n = 3) => pub.request({ method: 'anvil_mine', params: [`0x${n.toString(16)}`] });
const wait = async (seconds) => {
  await pub.request({ method: 'evm_increaseTime', params: [`0x${seconds.toString(16)}`] });
  await mine(2);
};
const send = async (who, address, abi_, functionName, args = [], value) => {
  const hash = await wallet(who).writeContract({ address, abi: abi_, functionName, args, value, gas: 5_000_000n });
  const r = await pub.waitForTransactionReceipt({ hash });
  return r;
};
const read = (address, abi_, functionName, args = []) => pub.readContract({ address, abi: abi_, functionName, args });
const tryTx = async (...a) => {
  try {
    const r = await send(...a);
    return r.status === 'success';
  } catch {
    return false;
  }
};

// Simulates withdraw like the site (eth_simulateV1) and returns the amount the contract would fix.
async function preview(vault, who, shares) {
  const id = await read(vault, vaultAbi, 'nextWithdrawalId');
  const r = await pub.request({
    method: 'eth_simulateV1',
    params: [
      {
        blockStateCalls: [
          {
            calls: [
              {
                from: acct[who].address,
                to: vault,
                data: encodeFunctionData({ abi: vaultAbi, functionName: 'withdraw', args: [shares, 0n, []] }),
              },
            ],
          },
        ],
        validation: false,
      },
      'latest',
    ],
  });
  const call = r[0].calls[0];
  if (call.status !== '0x1') {
    if (process.env.DEBUG) console.log('    sim error', JSON.stringify(call.error));
    return {
      error: call.error?.data
        ? decodeErrorResult({ abi: vaultAbi, data: call.error.data }).errorName
        : call.error?.message,
    };
  }
  for (const log of call.logs) {
    try {
      const e = decodeEventLog({ abi: vaultAbi, data: log.data, topics: log.topics });
      if (e.eventName === 'Withdrawn' && e.args.id === id) {
        return { assets: e.args.assets, closeNotional: e.args.closeNotional, closeFee: e.args.closeFee };
      }
    } catch {
      // Another contract's log (HyperCore system calls).
    }
  }
  return {};
}

async function agentOrder(vault, asset, isBuy, limitPx, sz, tif, reduceOnly = false) {
  const order = {
    account: vault,
    asset,
    isBuy,
    limitPx,
    sz,
    reduceOnly,
    tif,
    builder: '0x0000000000000000000000000000000000000000',
    builderFee: 0n,
    nonce: BigInt(Date.now()) + BigInt(Math.floor(Math.random() * 1e6)),
  };
  const digest = await read(dep.localCore, coreAbi, 'agentOrderDigest', [order]);
  const signature = await acct.agent.signMessage({ message: { raw: digest } });
  return tryTx('admin', dep.localCore, coreAbi, 'placeAgentOrderV2', [order, signature]);
}
const perp = async (asset) => {
  const [, szDecimals, , px] = await read(dep.localCore, coreAbi, 'perps', [asset]);
  return { szDecimals, px, human: Number(px) / 10 ** (6 - szDecimals) };
};
const pxE8 = (human, szDecimals) => BigInt(Math.round(human * 10 ** (6 - szDecimals))) * 10n ** BigInt(2 + szDecimals);
const markets = async (vault) =>
  (await read(dep.localCore, coreAbi, 'account', [vault])).positions.map((p) => p.asset).sort((a, b) => a - b);
const state = async (vault) => ({
  nav: await read(vault, vaultAbi, 'netAssets'),
  supply: await read(vault, vaultAbi, 'totalSupply'),
  price: await read(vault, vaultAbi, 'sharePrice'),
  owed: await read(vault, vaultAbi, 'totalOwed'),
  core: await read(dep.localCore, coreAbi, 'account', [vault]),
});

console.log('\n1. Setup: fund wallets, create an API-key vault, activate');
for (const who of ['leader', 'alice', 'bob', 'anyone']) {
  await pub.request({ method: 'anvil_setBalance', params: [acct[who].address, '0x56BC75E2D63100000'] });
  await send('admin', USDC, erc20, 'mint', [acct[who].address, 100_000n * 10n ** 6n]);
}
const fee = await read(dep.factory, factoryAbi, 'creationFee');
await send('leader', USDC, erc20, 'approve', [dep.factory, maxUint256]);
const params = {
  name: 'E2E',
  symbol: 'hvE2E',
  mode: 0,
  performanceFeeBps: 2000,
  entryFeeBps: 0,
  closeFeeBps: 5,
  minLeaderShareBps: 500,
  maxDrawdownBps: 2500,
  closeSlippageBps: 200,
  priceBandBps: 100,
  maxOrderNotionalBps: 5000,
  initialAgent: acct.agent.address,
  markets: [],
  lockupSeconds: 0,
  liquidityBufferBps: 0,
};
const created = await send(
  'leader',
  dep.factory,
  factoryAbi,
  'createVault',
  [params, 1000n * 10n ** 6n],
  fee + parseEther('0.05'),
);
const vault = parseEventLogs({ abi: factoryAbi, logs: created.logs, eventName: 'VaultCreated' })[0].args.vault;
await mine(2);
ok(await tryTx('leader', vault, vaultAbi, 'activate'), 'vault activated');
let s = await state(vault);
ok(s.core.accountValue === 999_000_000n, 'whole seed on Hyperliquid, 1 USDC account fee', $(s.core.accountValue));
ok(
  s.price === 10n ** 18n,
  "share price 1.000: the account fee came out of the leader's seed",
  String(Number(s.price) / 1e18),
);

console.log('\n2. Deposits: one transaction each, shares minted at once');
// Alice: a permit signature (no approve transaction) and the deposit, as the site does for a first deposit.
const price0 = (await state(vault)).price;
const aliceAssets = 5000n * 10n ** 6n;
// From the chain's clock: other runs on this devnet may have moved it ahead of the wall clock.
const permitDeadline = (await pub.getBlock()).timestamp + 1800n;
const permitSig = await acct.alice.signTypedData({
  domain: {
    name: await read(USDC, permitAbi, 'name'),
    version: await read(USDC, permitAbi, 'version'),
    chainId: 31337,
    verifyingContract: USDC,
  },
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
  message: {
    owner: acct.alice.address,
    spender: vault,
    value: aliceAssets,
    nonce: await read(USDC, permitAbi, 'nonces', [acct.alice.address]),
    deadline: permitDeadline,
  },
});
const { r: pr, s: ps, v: pv, yParity } = parseSignature(permitSig);
const permitDeposit = await send('alice', vault, vaultAbi, 'depositWithPermit', [
  aliceAssets,
  maxUint256,
  permitDeadline,
  Number(pv ?? BigInt(27 + yParity)),
  pr,
  ps,
]);
ok(permitDeposit.status === 'success', 'alice deposits with a permit: no approve transaction');
const aliceShares0 = await read(vault, vaultAbi, 'balanceOf', [acct.alice.address]);
ok(
  aliceShares0 === (aliceAssets * 10n ** 30n) / price0,
  'alice: shares minted in her deposit, at the price',
  `${Number(aliceShares0) / 1e18}`,
);
// Bob deposits the usual way (approve, then deposit).
await send('bob', USDC, erc20, 'approve', [vault, maxUint256]);
const price1 = (await state(vault)).price;
await send('bob', vault, vaultAbi, 'deposit', [3000n * 10n ** 6n, maxUint256]);
const bobShares0 = await read(vault, vaultAbi, 'balanceOf', [acct.bob.address]);
ok(
  bobShares0 === (3000n * 10n ** 6n * 10n ** 30n) / price1,
  'bob gets shares at the price',
  `${Number(bobShares0) / 1e18}`,
);
await mine(3);
s = await state(vault);
ok(
  Math.abs(Number(s.core.accountValue) - 8_999_000_000) < 10,
  'all deposits are margin on Hyperliquid',
  $(s.core.accountValue),
);

console.log('\n3. Orders: market, Ioc miss, resting limit filled by the market, Alo, cancel, leverage');
const btc = await perp(0);
const lot = 10n ** BigInt(8 - btc.szDecimals);
const size = (BigInt(Math.floor((20_000 / btc.human) * 1e8)) / lot) * lot; // ~$20k long: ~2.2x the vault
ok(
  await agentOrder(vault, 0, true, pxE8(btc.human * 1.01, btc.szDecimals), size, 3),
  'market long fills (Ioc crossing)',
);
ok(
  !(await agentOrder(vault, 0, true, pxE8(btc.human * 0.99, btc.szDecimals), lot * 10n, 3)),
  'Ioc below the market is refused',
);
const restPx = btc.human * 0.999;
ok(await agentOrder(vault, 0, true, pxE8(restPx, btc.szDecimals), lot * 20n, 2), 'Gtc below the market rests');
ok((await read(dep.localCore, coreAbi, 'openOrdersOf', [vault])).length === 1, 'one open order');
ok(
  !(await agentOrder(vault, 0, false, pxE8(btc.human * 0.99, btc.szDecimals), lot * 10n, 1)),
  'Alo that would cross is refused',
);
const posBefore = (await read(dep.localCore, coreAbi, 'positions', [vault, 0]))[0];
await send('admin', dep.localCore, coreAbi, 'setPrices', [
  [0],
  [BigInt(Math.round(restPx * 0.998 * 10 ** (6 - btc.szDecimals)))],
]);
const posAfter = (await read(dep.localCore, coreAbi, 'positions', [vault, 0]))[0];
ok(
  posAfter - posBefore === 20n * 10n ** 0n * BigInt(lot / 10n ** BigInt(8 - btc.szDecimals)) * 1n ||
    posAfter > posBefore,
  'resting order filled when the price came down',
  `${posBefore} → ${posAfter}`,
);
ok((await read(dep.localCore, coreAbi, 'openOrdersOf', [vault])).length === 0, 'no open orders left');
ok(await agentOrder(vault, 0, true, pxE8(btc.human * 0.95, btc.szDecimals), lot * 5n, 2), 'another Gtc rests');
const oid = (await read(dep.localCore, coreAbi, 'openOrdersOf', [vault]))[0].oid;
{
  const nonce = BigInt(Date.now());
  const d = await read(dep.localCore, coreAbi, 'cancelDigest', [vault, oid, nonce]);
  const sig = await acct.agent.signMessage({ message: { raw: d } });
  ok(await tryTx('admin', dep.localCore, coreAbi, 'cancelAgentOrder', [vault, oid, nonce, sig]), 'agent cancels it');
}
ok((await read(dep.localCore, coreAbi, 'openOrdersOf', [vault])).length === 0, 'order gone');
{
  const nonce = BigInt(Date.now());
  const d = await read(dep.localCore, coreAbi, 'leverageDigest', [vault, 0, 10, nonce]);
  const sig = await acct.agent.signMessage({ message: { raw: d } });
  ok(
    await tryTx('admin', dep.localCore, coreAbi, 'updateAgentLeverage', [vault, 0, 10, nonce, sig]),
    'leverage set to 10x',
  );
}
ok((await read(dep.localCore, coreAbi, 'leverageOf', [vault, 0])) === 10, 'leverage reads 10x');

console.log('\n4. Market up 3%: share price follows, performance fee on the next deposit/withdrawal');
await send('admin', dep.localCore, coreAbi, 'setPrices', [
  [0],
  [BigInt(Math.round(btc.human * 1.03 * 10 ** (6 - btc.szDecimals)))],
]);
await mine(3);
const up = await state(vault);
ok(up.price > s.price, 'share price rose with the long', `${Number(s.price) / 1e18} → ${Number(up.price) / 1e18}`);
const navFromCore = up.core.accountValue; // all on Core
ok(
  BigInt(up.nav) === BigInt(navFromCore),
  'NAV = Hyperliquid account value (nothing on HyperEVM)',
  `${$(up.nav)} vs ${$(navFromCore)}`,
);

console.log('\n5. Bob withdraws a little: free margin covers it, the preview equals the payout');
const bobShares = (await read(vault, vaultAbi, 'balanceOf', [acct.bob.address])) / 10n;
let p = await preview(vault, 'bob', bobShares);
const bobBefore = await read(USDC, erc20, 'balanceOf', [acct.bob.address]);
// Withdraw (amount fixed at once), then the calls the site asks for until it is paid.
const withdraw = async (who, shares) => {
  const r = await send(who, vault, vaultAbi, 'withdraw', [shares, 0n, await markets(vault)]);
  return parseEventLogs({ abi: vaultAbi, logs: r.logs, eventName: 'Withdrawn' })[0].args.id;
};
const settled = async (id) => {
  const logs = await pub.getContractEvents({
    address: vault,
    abi: vaultAbi,
    eventName: 'Withdrawn',
    fromBlock: 0n,
  });
  return logs.find((l) => l.args.id === id)?.args;
};
const payout = async (who, id) => {
  let rounds = 0;
  await mine(2); // the USDC asked from HyperCore lands
  for (; rounds < 8; rounds++) {
    if ((await read(vault, vaultAbi, 'withdrawal', [id])).paid) break;
    // The one call the site asks the wallet for: pays, or closes what is missing and brings the USDC.
    await send(who, vault, vaultAbi, 'processWithdrawal', [id, await markets(vault)]);
    if ((await read(vault, vaultAbi, 'withdrawal', [id])).paid) {
      rounds++;
      break;
    }
    await wait(31);
  }
  return rounds;
};
let id = await withdraw('bob', bobShares);
let rounds = await payout('bob', id);
let ev = await settled(id);
ok(
  p.assets !== undefined && near(p.assets, ev.assets),
  'preview = amount fixed by the withdrawal (within price moves)',
  `${$(p.assets)} / ${$(ev.assets)}`,
);
ok(ev.closeNotional === 0n, 'a small withdrawal closes nothing');
ok(
  (await read(USDC, erc20, 'balanceOf', [acct.bob.address])) - bobBefore === ev.assets,
  'Bob received exactly that',
  `in ${rounds} payout call(s)`,
);
ok(rounds === 1, 'a withdrawal free USDC covers takes one call after the withdrawal', String(rounds));

console.log('\n6. Alice withdraws everything: margin is short, her share of the position is closed');
{
  const now = await perp(0);
  const big = (BigInt(Math.floor((55_000 / now.human) * 1e8)) / lot) * lot;
  ok(
    await agentOrder(vault, 0, true, pxE8(now.human * 1.01, now.szDecimals), big, 3),
    'leader adds to the long: most margin in use',
  );
}
await mine(3);
const aliceShares = await read(vault, vaultAbi, 'balanceOf', [acct.alice.address]);
const beforeExit = await state(vault);
p = await preview(vault, 'alice', aliceShares);
const aliceBefore = await read(USDC, erc20, 'balanceOf', [acct.alice.address]);
id = await withdraw('alice', aliceShares);
rounds = await payout('alice', id);
ev = await settled(id);
ok(
  p.assets !== undefined && near(p.assets, ev.assets),
  'preview = amount fixed by the withdrawal (within price moves)',
  `${$(p.assets)} / ${$(ev.assets)}`,
);
ok(
  ev.closeNotional > 0n,
  'her share of positions closed',
  `${$(ev.closeNotional)} closed, ${$(ev.closeFee)} charged once`,
);
ok(
  (await read(USDC, erc20, 'balanceOf', [acct.alice.address])) - aliceBefore >= ev.assets - 1_000_000n,
  'Alice received her payout',
  `${$((await read(USDC, erc20, 'balanceOf', [acct.alice.address])) - aliceBefore)} in ${rounds + 1} step(s)`,
);
const afterExit = await state(vault);
const stayersBefore = Number(beforeExit.price) / 1e18,
  stayersAfter = Number(afterExit.price) / 1e18;
ok(
  stayersAfter >= stayersBefore * 0.9999,
  'stayers did not pay for her exit (price kept)',
  `${stayersBefore.toFixed(6)} → ${stayersAfter.toFixed(6)}`,
);
ok(afterExit.owed === 0n, 'nothing owed');

console.log('\n7. Emergency stop: the stop closes everything, anyone distributes at one price');
ok(
  await tryTx('leader', vault, vaultAbi, 'triggerEmergency', [0n, await markets(vault), [], []]),
  'leader stops the vault, closing every position',
);
ok(!(await agentOrder(vault, 0, true, pxE8(btc.human * 1.05, btc.szDecimals), lot, 3)), 'API key no longer trades');
await mine(3);
let steps = 0;
for (; steps < 30 && (await read(dep.localCore, coreAbi, 'account', [vault])).positions.length > 0; steps++) {
  await wait(61);
  ok(
    await tryTx('anyone', vault, vaultAbi, 'emergencyClose', [await markets(vault)]),
    `closing what is left ${steps + 1}`,
  );
  await mine(3);
}
ok(
  (await read(dep.localCore, coreAbi, 'account', [vault])).positions.length === 0,
  'no positions left',
  `${steps} extra steps`,
);
const holdersBefore = Object.fromEntries(
  await Promise.all(
    ['bob', 'leader'].map(async (who) => [who, await read(USDC, erc20, 'balanceOf', [acct[who].address])]),
  ),
);
for (let i = 0; i < 20; i++) {
  const cursor = await read(vault, vaultAbi, 'distributeCursor');
  const holders = await read(vault, vaultAbi, 'holderCount');
  const perShare = await read(vault, vaultAbi, 'paidPerShare');
  const idle = await read(vault, vaultAbi, 'idleAssets');
  if (perShare > 0n && cursor >= holders && idle < 10_000_000n) break;
  await mine(11);
  await tryTx('anyone', vault, vaultAbi, 'distribute', [25n]);
}
const paidPerShare = await read(vault, vaultAbi, 'paidPerShare');
ok(paidPerShare > 0n, 'distribution paid out', `${Number(paidPerShare) / 1e18} per share`);
for (const who of ['bob', 'leader']) {
  const got = (await read(USDC, erc20, 'balanceOf', [acct[who].address])) - holdersBefore[who];
  ok(
    (await read(vault, vaultAbi, 'holderPaidPerShare', [acct[who].address])) === paidPerShare,
    `${who} paid ${$(got)}, every round`,
  );
}
const end = await state(vault);
ok(end.owed === 0n, 'all withdrawals paid');
ok(
  (await read(vault, vaultAbi, 'totalSupply')) === (await read(vault, vaultAbi, 'DEAD_SHARES')),
  'every holder paid, the platform too',
);

console.log('\n8. Hyperliquid vault through a personal account: lock, withdraw, claim');
const HLP = '0xdfc24b077bc1425AD1DEA75bCB6f8158E10Df303';
await send('bob', USDC, erc20, 'approve', [dep.accountFactory, maxUint256]);
await send('bob', dep.accountFactory, accFactoryAbi, 'deposit', [HLP, 500n * 10n ** 6n]);
const account = await read(dep.accountFactory, accFactoryAbi, 'accountOf', [acct.bob.address]);
// The first deposit creates the account on HyperCore; it goes into the vault from the next block.
await mine(2);
if ((await read(account, accAbi, 'pendingTarget')) !== '0x0000000000000000000000000000000000000000') {
  ok(await tryTx('anyone', account, accAbi, 'investPending'), 'anyone puts the first deposit into the vault');
}
await mine(2);
let [equity, lockedUntil] = await read(account, accAbi, 'position', [HLP]);
ok(equity > 0n, 'equity in HLP', $(equity));
ok(
  !(await tryTx('bob', account, accAbi, 'withdraw', [HLP, 0n])),
  'withdraw refused while locked',
  `locked until ${new Date(Number(lockedUntil) * 1000).toISOString()}`,
);
await pub.request({ method: 'evm_increaseTime', params: ['0x' + (4 * 86400 + 60).toString(16)] });
await mine(1);
const bobBal = await read(USDC, erc20, 'balanceOf', [acct.bob.address]);
ok(await tryTx('bob', account, accAbi, 'withdraw', [HLP, 0n]), 'withdraw after the 4-day lock');
await mine(3);
ok(await tryTx('anyone', account, accAbi, 'claim'), 'anyone claims it to Bob');
const got = (await read(USDC, erc20, 'balanceOf', [acct.bob.address])) - bobBal;
ok(got === equity, 'Bob got his HLP equity back', $(got));

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
