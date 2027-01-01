/**
 * One math for the site and the indexer. Pure TypeScript: no React, no
 * Next, no `@/` alias, no environment, relative imports with their `.ts` extension, so the indexer imports these
 * files directly (`../../web/lib/math/returns.ts`) and the two packages cannot compute a figure two ways. The site
 * imports `@/lib/math` or `@/lib/math/<file>`.
 *
 * Definitions settled here (owner decisions, 2026-12-28):
 *  - return = time-weighted: the change of the vault's line (exact share price where the contract has one, the PnL
 *    index of `portfolio` for a HyperCore account) over a window ending at the record's last point; a record shorter
 *    than the window lies inside it, so the window's return is the whole record's (rankings still ask a month);
 *  - drawdown = the deepest fall from a peak of that same line, over the record or the last 30 days;
 *  - flows leave the leader's seed out (it is the leader's stake); the leader's own row still counts it as put in;
 *  - depositor result = value + takenOut − putIn, and over putIn;
 *  - vault of the week = 30-day return ÷ max(30-day drawdown, 5 %), 90+ days, $10K+, protocol vaults left out;
 *  - a parent vault's TVL = its own account value + Σ children's.
 */
export * from './account.ts';
export * from './depositors.ts';
export * from './deposits.ts';
export * from './drawdown.ts';
export * from './exposure.ts';
export * from './fees.ts';
export * from './flows.ts';
export * from './holdings.ts';
export * from './perfSeries.ts';
export * from './pnl.ts';
export * from './portfolio.ts';
export * from './ranking.ts';
export * from './record.ts';
export * from './returns.ts';
export * from './risk.ts';
export * from './series.ts';
export * from './stake.ts';
export * from './thresholds.ts';
export * from './tvl.ts';
export * from './units.ts';
export * from './figures.ts';
