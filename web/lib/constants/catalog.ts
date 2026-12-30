import { formatEther } from 'viem';

import * as site from '@/lib/config/constants';
import { NUMBER_LOCALE } from '@/lib/utils/format';
import {
  accountConstants,
  constantDocs,
  factoryConstants,
  ordersConstants,
  profileConstants,
  queueConstants,
  valuationConstants,
  vaultConstants,
} from '@/lib/contracts/generated/constants';

export type ConstantRow = { name: string; value: string; meaning: string };
export type ConstantGroup = { key: string; source: string; rows: ConstantRow[] };

/** How a contract constant reads to a person, by name: basis points, durations and USDC amounts. */
const USDC_6 = new Set(['MIN_WITHDRAWAL', 'MAX_ACTIVATION_CUT', 'MIN_SEED', 'MIN_ORDER_USD', 'DUST_USD']);
const RAW = new Set(['BPS', 'PRICE_SCALE', 'INITIAL_PRICE', 'DEAD_SHARES', 'USDC_TOKEN']);
const DURATION = /(_DELAY|_WINDOW|_GRACE|_TTL|^MAX_LOCKUP)$/;

const duration = (seconds: number) => {
  if (seconds % 86_400 === 0) return `${seconds / 86_400} ${seconds === 86_400 ? 'day' : 'days'}`;
  if (seconds % 3600 === 0) return `${seconds / 3600} h`;
  if (seconds % 60 === 0) return `${seconds / 60} min`;
  return `${seconds} s`;
};
const pct = (bps: number) => `${(bps / 100).toLocaleString(NUMBER_LOCALE, { maximumFractionDigits: 2 })}%`;

function contractValue(name: string, value: bigint): string {
  if (RAW.has(name)) return value.toString();
  if (name.endsWith('_BPS')) return pct(Number(value));
  if (DURATION.test(name)) return duration(Number(value));
  if (USDC_6.has(name)) return `$${(Number(value) / 1e6).toLocaleString(NUMBER_LOCALE)}`;
  if (name === 'PRECOMPILE_GAS') return `${Number(value).toLocaleString(NUMBER_LOCALE)} gas`;
  return Number(value).toLocaleString(NUMBER_LOCALE);
}

const contract = (key: string, file: string, values: Record<string, bigint>): ConstantGroup => ({
  key,
  source: `contracts/src/${file}.sol`,
  rows: Object.entries(values).map(([name, value]) => ({
    name,
    value: contractValue(name, value),
    meaning: constantDocs[file.split('/').pop()!]?.[name] ?? '',
  })),
});

/** Every hardcoded value, contracts first (read from their sources), then the site's own. */
export function constantGroups(): ConstantGroup[] {
  const bps = (value: bigint) => pct(Number(value));
  return [
    contract('vault', 'OpenVaultBase', vaultConstants),
    contract('queue', 'OpenVaultQueue', queueConstants),
    contract('factory', 'VaultFactory', factoryConstants),
    contract('account', 'VaultAccountFactory', accountConstants),
    contract('profiles', 'VaultProfileRegistry', profileConstants),
    contract('orders', 'libraries/CoreOrders', ordersConstants),
    contract('valuation', 'libraries/CoreValuation', valuationConstants),
    {
      key: 'site',
      source: 'web/lib/config/constants.ts',
      rows: [
        {
          name: 'HL_TAKER_FEE_PCT',
          value: `${site.HL_TAKER_FEE_PCT}%`,
          meaning: "Hyperliquid's base taker fee, for order previews.",
        },
        {
          name: 'HL_MAKER_FEE_PCT',
          value: `${site.HL_MAKER_FEE_PCT}%`,
          meaning: "Hyperliquid's base maker fee, for order previews.",
        },
        {
          name: 'DEPOSIT_PRICE_ROOM_BPS',
          value: bps(site.DEPOSIT_PRICE_ROOM_BPS),
          meaning: 'A deposit reverts if the share price rises more than this above the quote before it lands.',
        },
        {
          name: 'WITHDRAW_SLIPPAGE_BPS',
          value: bps(site.WITHDRAW_SLIPPAGE_BPS),
          meaning: 'A withdrawal reverts if it would pay more than this below the quote.',
        },
        {
          name: 'WITHDRAW_BAND_DEFAULT_BPS',
          value: bps(BigInt(site.WITHDRAW_BAND_DEFAULT_BPS)),
          meaning: "The price band of a withdrawal's closes the ticket starts at; the withdrawer can change it.",
        },
        {
          name: 'AGENT_WITHDRAW_MARKETS',
          value: String(site.AGENT_WITHDRAW_MARKETS),
          meaning: "Most perp markets an API vault's withdrawal closes in one call, the largest positions first.",
        },
        {
          name: 'PERMIT_TTL_S',
          value: duration(Number(site.PERMIT_TTL_S)),
          meaning: 'How long a deposit permit signature stays valid.',
        },
        {
          name: 'MIN_USEFUL_DEPOSIT',
          value: `$${Number(site.MIN_USEFUL_DEPOSIT) / 1e6}`,
          meaning: 'Under this room a vault is shown as closed to deposits.',
        },
        {
          name: 'EMPTY_VAULT_USD',
          value: `$${site.EMPTY_VAULT_USD}`,
          meaning: 'Under this NAV a vault counts as empty and its returns are not shown.',
        },
        {
          name: 'SMALL_TVL_USD',
          value: `$${site.SMALL_TVL_USD.toLocaleString(NUMBER_LOCALE)}`,
          meaning: 'The vault list hides vaults under this TVL unless asked.',
        },
        {
          name: 'MARKET_SLIPPAGE',
          value: `${site.MARKET_SLIPPAGE * 100}%`,
          meaning:
            'A market order is an IOC limit at most this far from the mid (strict vaults: also within 80% of their band).',
        },
        {
          name: 'TRADER_TTL_S',
          value: duration(site.TRADER_TTL_S),
          meaning: 'How long a strict-mode trading key stays valid.',
        },
        {
          name: 'TRADER_GAS_HYPE',
          value: `${formatEther(site.TRADER_GAS_HYPE)} HYPE`,
          meaning: 'HYPE sent to the trading key with Enable trading and each top-up.',
        },
        {
          name: 'ORDER_GAS',
          value: `${Number(site.ORDER_GAS).toLocaleString(NUMBER_LOCALE)} gas`,
          meaning: 'Gas of one strict order at most, for the cost shown in the terminal.',
        },
        {
          name: 'TRADER_LOW_ORDERS',
          value: String(site.TRADER_LOW_ORDERS),
          meaning: 'Below this many orders of gas left, the terminal offers a top-up.',
        },
        {
          name: 'CORE_GAS_HYPE',
          value: `${site.CORE_GAS_HYPE} HYPE`,
          meaning: 'HYPE a vault keeps on HyperCore for transfer gas, hidden from its trading balances.',
        },
        {
          name: 'SMALL_BLOCK_GAS',
          value: `${Number(site.SMALL_BLOCK_GAS).toLocaleString(NUMBER_LOCALE)} gas`,
          meaning: 'Gas a HyperEVM small block holds; a showcase save is sent with less than this.',
        },
        {
          name: 'IPFS_GATEWAY',
          value: site.IPFS_GATEWAY,
          meaning: 'Public gateway that loads a showcase avatar given as an ipfs:// address.',
        },
        {
          name: 'allowlist.maxDeviation',
          value: `${site.ALLOWLIST_RULES.maxDeviation * 100}%`,
          meaning: "scripts/allowlist.py: a spot pair is allowed only if it trades this close to its perp's oracle.",
        },
        {
          name: 'allowlist.minVolumeUsd',
          value: `$${site.ALLOWLIST_RULES.minVolumeUsd.toLocaleString(NUMBER_LOCALE)}`,
          meaning: 'scripts/allowlist.py: and trades at least this much a day.',
        },
        {
          name: 'allowlist.spotAliases',
          value: Object.entries(site.ALLOWLIST_RULES.spotAliases)
            .map(([token, perp]) => `${token}: ${perp}`)
            .join(', '),
          meaning: "scripts/allowlist.py: bridge wrappers checked by hand, priced at that perp's oracle.",
        },
        {
          name: 'allowlist.approvedDexes',
          value: site.ALLOWLIST_RULES.approvedDexes.join(', '),
          meaning: 'scripts/allowlist.py: HIP-3 dexes it may allow (USDC collateral and live markets also required).',
        },
      ],
    },
  ];
}
