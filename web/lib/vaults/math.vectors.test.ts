import { describe, expect, it } from 'vitest';

import vectors from '@/lib/contracts/generated/vault-math-vectors.json';

import * as math from './math';

/**
 * The golden vectors of VaultMath (contracts/test/vectors/VaultMathVectors.t.sol → contracts/vectors/vault-math.json,
 * copied by `npm run contracts:sync`): every case of every function, run through the site's mirror. Numbers are
 * decimal strings (bigint), booleans booleans, `uint256[]` nested arrays of strings; the arguments are in the
 * Solidity order. The three functions over `VaultMath.Assets` take the struct's nine fields as one object here.
 */

type Vector = { fn: string; in: unknown[]; out: unknown[] };
type Value = bigint | boolean | bigint[];

const toValue = (v: unknown): Value => {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') return BigInt(v);
  if (Array.isArray(v)) return v.map((x) => BigInt(x as string));
  throw new Error(`unexpected vector value ${JSON.stringify(v)}`);
};

const ASSET_FIELDS = [
  'evm',
  'reserved',
  'owed',
  'transit',
  'core',
  'unsellable',
  'gapUp',
  'gapDown',
  'supply',
] as const;
const OVER_ASSETS = new Set(['assets', 'exitValue', 'entryValue']);

const cases = (vectors as Vector[]).reduce((map, v) => {
  map.set(v.fn, [...(map.get(v.fn) ?? []), v]);
  return map;
}, new Map<string, Vector[]>());

const run = (fn: string, args: Value[]): Value[] => {
  if (OVER_ASSETS.has(fn)) {
    const a = Object.fromEntries(ASSET_FIELDS.map((field, i) => [field, args[i]])) as math.Assets;
    return [(math[fn as 'assets' | 'exitValue' | 'entryValue'] as (a: math.Assets) => bigint)(a)];
  }
  const mirror = (math as Record<string, unknown>)[fn];
  if (typeof mirror !== 'function') throw new Error(`lib/vaults/math.ts has no mirror of VaultMath.${fn}`);
  const result = (mirror as (...a: Value[]) => Value | readonly Value[])(...args);
  return Array.isArray(result) ? [...result] : [result as Value];
};

describe('VaultMath vectors', () => {
  it('has cases for every function', () => {
    expect(cases.size).toBeGreaterThan(0);
    for (const fn of cases.keys()) expect(typeof (math as Record<string, unknown>)[fn], fn).toBe('function');
  });

  for (const [fn, list] of cases) {
    it(`${fn} (${list.length} cases)`, () => {
      for (const v of list) {
        const got = run(fn, v.in.map(toValue));
        const want = v.out.map(toValue);
        expect(got, `${fn}(${v.in.map(String).join(', ')})`).toEqual(want);
      }
    });
  }
});
