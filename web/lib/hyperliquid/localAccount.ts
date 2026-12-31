import type { ContractFunctionReturnType } from 'viem';

import { localCoreAbi } from '@/lib/contracts';
import type { CoreAccountView } from '@/lib/types/core';
import { usdcToNumber } from '@/lib/utils/format';

type LocalAccount = ContractFunctionReturnType<typeof localCoreAbi, 'view', 'account'>;
type LocalOrders = ContractFunctionReturnType<typeof localCoreAbi, 'view', 'openOrdersOf'>;

/** The simulated HyperCore's account, as the page shows any Hyperliquid account (also used by the parity tests). */
export function localAccountView(view: LocalAccount, orders: LocalOrders): CoreAccountView {
  const usd = (value: bigint) => usdcToNumber(value);
  return {
    accountValue: usd(view.accountValue),
    marginUsed: usd(view.marginUsed),
    withdrawable: usd(view.withdrawable),
    exposure: usd(view.ntlPos),
    // The simulator does not report it; the terminal works it out from each market's max leverage.
    maintenanceMargin: null,
    positions: view.positions.map((p) => {
      const size = Number(p.szi) / 10 ** p.szDecimals;
      const px = Number(p.px) / 10 ** (6 - p.szDecimals);
      const value = Math.abs(size) * px;
      const entry = usd(p.entryNtl);
      const pnl = size > 0 ? value - entry : entry - value;
      return {
        coin: p.coin,
        size,
        entryPx: entry / Math.abs(size),
        positionValue: value,
        unrealizedPnl: pnl,
        liquidationPx: p.liquidationPx > 0n ? Number(p.liquidationPx) / 10 ** (6 - p.szDecimals) : null,
        leverage: p.leverage,
        leverageType: 'cross' as const,
        markPx: px,
        roe: entry > 0 ? pnl / (entry / p.leverage) : 0,
        funding: null,
      };
    }),
    openOrders: orders.map((order) => ({
      oid: Number(order.oid),
      coin: order.coin,
      side: order.isBuy ? ('B' as const) : ('A' as const),
      limitPx: String(Number(order.limitPx) / 1e8),
      sz: String(Number(order.sz) / 1e8),
      orderType: 'Limit',
      origSz: String(Number(order.sz) / 1e8),
      reduceOnly: order.reduceOnly,
      timestamp: null,
      trigger: null,
      triggerPx: null,
      positionTpsl: false,
      // The devnet's book only holds API-key orders, which carry no client order id.
      cloid: null,
    })),
    spot: view.spotBalances.map((b) => ({
      coin: b.coin,
      token: Number(b.token),
      total: Number(b.total) / 10 ** b.weiDecimals,
      entryNtl: null,
    })),
  };
}
