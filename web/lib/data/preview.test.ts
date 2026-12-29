import { beforeEach, expect, it, vi } from 'vitest';
import type { Address } from 'viem';

/** The factory's list, how often it was read, and the other reads; those answer for a vault of one share, after `wait`
 *  when the test holds them. */
const chain = vi.hoisted(() => ({
  vaults: [] as string[],
  lists: 0,
  others: 0,
  down: false,
  wait: null as Promise<void> | null,
}));
vi.mock('viem', async (original) => ({
  ...(await original<typeof import('viem')>()),
  createPublicClient: () => ({
    getBlock: async () => ({ timestamp: 0n }),
    readContract: async ({ functionName }: { functionName: string }) => {
      if (functionName === 'vaults') chain.lists++;
      else chain.others++;
      if (chain.down) throw new Error('the RPC is down');
      if (functionName !== 'vaults' && chain.wait) await chain.wait;
      if (functionName === 'vaults') return chain.vaults;
      return { name: 'Basis desk', mode: 1, profile: { name: '', headline: '' } }[functionName] ?? 1n;
    },
  }),
}));

/** The indexer's list, how often it was read, and how often it was asked for one vault. */
const indexer = vi.hoisted(() => ({ vaults: [] as string[], foreign: [] as string[], lists: 0, others: 0 }));
vi.mock('./indexer/client', async (original) => ({ ...(await original<object>()), indexerClient: {} }));
vi.mock('./indexer/sources', () => ({
  indexerVaults: {
    read: async () => {
      indexer.lists++;
      const ours = indexer.vaults.map((vault) => ({ address: vault, kind: 'public' }));
      return { data: [...ours, ...indexer.foreign.map((vault) => ({ address: vault, kind: 'hyperliquid' }))] };
    },
  },
  indexerVault: {
    read: async (input: { address: string }) => {
      indexer.others++;
      if (!indexer.vaults.includes(input.address)) throw new Error('404');
      return { data: { name: 'Indexed desk' }, asOf: Date.now() / 1000 };
    },
  },
}));
vi.mock('./apply', () => ({ statsOf: (record: object) => record }));

const address = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Address;
const load = async () => (await import('./preview')).readVaultPreview;

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 });
  Object.assign(chain, { vaults: [address(1)], lists: 0, others: 0, down: false, wait: null });
  Object.assign(indexer, { vaults: [], foreign: [], lists: 0, others: 0 });
  return () => vi.useRealTimers();
});

it('reads the list once for any number of made-up addresses', async () => {
  const readVaultPreview = await load();
  const answers = await Promise.all(Array.from({ length: 50 }, (_, i) => readVaultPreview(address(i + 100))));
  expect(answers.every((vault) => vault === null)).toBe(true);
  expect((await readVaultPreview(address(1)))?.name).toBe('Basis desk');
  expect(chain.lists).toBe(1);
});

it.each([true, false])(
  'asks nothing else about them while the chain is silent (it answered before: %s)',
  async (was) => {
    const readVaultPreview = await load();
    if (was) expect(await readVaultPreview(address(100))).toBeNull();
    chain.down = true;
    chain.lists = 0;
    vi.setSystemTime(Date.now() + 2_000);
    const answers = await Promise.allSettled(Array.from({ length: 50 }, (_, i) => readVaultPreview(address(i + 100))));
    expect(answers.every(({ status }) => status === 'rejected')).toBe(true);
    expect([chain.lists, chain.others]).toEqual([1, 0]);
    expect([indexer.lists, indexer.others]).toEqual([1, 0]);
  },
);

it('takes the indexer’s word for a vault while the chain is silent', async () => {
  const readVaultPreview = await load();
  chain.down = true;
  indexer.vaults = [address(1)];
  expect((await readVaultPreview(address(1)))?.name).toBe('Indexed desk');
});

it('reads nothing of Hyperliquid’s own vaults, though the indexer lists them', async () => {
  const readVaultPreview = await load();
  chain.down = true;
  Object.assign(indexer, { vaults: [address(1)], foreign: [address(9)] });
  await expect(readVaultPreview(address(9))).rejects.toThrow('the RPC is down');
  chain.down = false;
  vi.setSystemTime(Date.now() + 2_000);
  expect(await readVaultPreview(address(9))).toBeNull();
  expect([chain.others, indexer.others]).toEqual([0, 0]);
});

it('keeps a vault’s answer, however many made-up addresses are asked for meanwhile', async () => {
  const readVaultPreview = await load();
  await readVaultPreview(address(1));
  const reads = chain.others;
  await Promise.all(Array.from({ length: 600 }, (_, i) => readVaultPreview(address(i + 100))));
  await readVaultPreview(address(1));
  expect(chain.others).toBe(reads);
});

it('finds a vault created after the list was read', async () => {
  const readVaultPreview = await load();
  expect(await readVaultPreview(address(2))).toBeNull();
  chain.vaults = [address(1), address(2)];
  vi.setSystemTime(Date.now() + 2_000);
  expect((await readVaultPreview(address(2)))?.name).toBe('Basis desk');
});

it('says that nobody could tell, and asks again', async () => {
  const readVaultPreview = await load();
  chain.down = true;
  await expect(readVaultPreview(address(1))).rejects.toThrow('the RPC is down');
  chain.down = false;
  vi.setSystemTime(Date.now() + 2_000);
  expect((await readVaultPreview(address(1)))?.name).toBe('Basis desk');
});

it('gives a page the site’s own preview when the vault’s record is slow, and finishes the read all the same', async () => {
  const { readVaultPreview, readVaultPreviewWithin } = await import('./preview');
  let answer!: () => void;
  chain.wait = new Promise((resolve) => {
    answer = resolve;
  });
  expect(await readVaultPreviewWithin(address(1), 20)).toBeNull();
  const started = chain.others;
  // The second page asked meanwhile joins the read under way rather than starting its own.
  expect(await readVaultPreviewWithin(address(1), 20)).toBeNull();
  expect(chain.others).toBe(started);
  answer();
  expect((await readVaultPreview(address(1)))?.name).toBe('Basis desk');
  const reads = chain.others;
  expect((await readVaultPreviewWithin(address(1), 20))?.name).toBe('Basis desk');
  expect(chain.others).toBe(reads);
});
