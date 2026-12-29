# TypeScript / Next.js — Code Style (OpenVaults web)

> Inherits `../../docs/codestyle/README.md`. Adds the TypeScript and Next.js rules.

## Lint & format

- Prettier (`.prettierrc`, same as site): `printWidth: 120`, single quotes, `trailingComma: all`,
  `singleAttributePerLine: true`.
- ESLint flat config: `@eslint/js` + `typescript-eslint` + `eslint-plugin-react` + `eslint-config-prettier`;
  `no-explicit-any` is an error.
- TypeScript `strict`, `@/*` alias, `moduleResolution: bundler`.

## Structure (App Router, Next 16 / React 19)

```
app/[locale]/            pages: / (landing), /app (Discover), /portfolio, /compare, /create, /test-cases,
                         /vault/[address] (factsheet), /vault/[address]/studio, /vault/[address]/trade,
                         /vault/[address]/created (after creation), /vault/[address]/welcome (showcase),
                         /hyperliquid/[address], /admin, /constants, /how-it-works, /terms, /risks, /docs
app/og/[file]/           pictures of link previews: /og/site.png, /og/<vault address>.png
assets/fonts/            the product's faces as TrueType, for those pictures (the pages use next/font)
components/{Name}/       {Name}.tsx + {Name}.module.scss — features; AppShell/appPaths.ts holds the app's routes
ui/{Name}/               primitives: Button, Card, Input, Tabs (segmented), TabBar (underline), Tag, EmptyState, Badge,
                         DotBar, Slider, Confirm…
lib/
  config/                network.ts (chain, USDC, deployment, explorerUrl), constants.ts (site values), wagmi.ts
  contracts/             index.ts + generated/ (from Foundry, do not edit; constants.ts has every contract constant)
  hooks/                 useVault, useVaultStats, useVaultActions, useTx, useCoreAccount, useMarkets, useWithdrawFlow…
  share/                 the share card: its words and layout, drawn by app/og on the server and by
                         components/ShareCard in the browser (paint.ts)
  hyperliquid/           SDK clients, API-key storage, order precision
  types/                 zod schemas + domain types (vault.ts with the create limits, market.ts with asset ids)
  utils/                 format.ts (units and display), address.ts, motion.ts
  vaults/                pure vault math shared with the contracts (math.ts, quotes.ts) and the figures the pages
                         show (stats.ts, discover.ts, studio.ts), each with a vitest file
i18n/                    next-intl: locales.ts, routing.ts, request.ts, messages.json (English only)
styles/                  variables, mixins, reset, shared.module.scss
```

## Patterns

- Pages are server components that read `params` and render one client feature component.
- **Chain reads**: wagmi `useReadContract(s)` in `lib/hooks`; components never call viem directly.
- **Chain writes**: only through `useVaultActions` / `useTx` (send → receipt → invalidate queries).
- **Hyperliquid**: `getInfoClient()` / `getSubscriptionClient()` singletons; the API key lives in `agentKey.ts`.
- **Prices and sizes** for orders go through `lib/hyperliquid/precision.ts` (tick/lot rules, 1e8 CoreWriter units).
- Forms: react-hook-form + zod, schemas in `lib/types/`, mirroring contract validation.
- Styling: SCSS modules, `@use '@/styles/variables'`, `clsx`; colours only from tokens (`variables.scss`, the app
  theme's `--app-*` properties).
- Contract values (limits, bps caps, offsets) come from `lib/contracts/generated/constants.ts` or a live factory read
  (`limits()`, `tunables()`), never a literal; units are named at the boundary (`usdcToNumber`, `sharesToNumber`,
  bps vs tenths of a bp).
- A formula or format used by two components goes to `lib/vaults` or `lib/utils` with a test, not into either one.
- One component per thing (`docs/design/UI_DUPLICATES.md`): a tag is `ui/Tag`, a tab strip `ui/TabBar`, an empty
  block `ui/EmptyState`, a positions or orders table `components/Positions`, a trades list `components/Trades`, a
  key-figure strip `components/KeyFigure`, a vault's ink-and-name cell `components/VaultBits/VaultName`. Data
  tables, numeric cells, tones and vault-name cells come from the mixins in `styles/mixins.scss` (`dataTable`,
  `numCell`, `tones`, `vaultName`, `meterCell`…); a module includes them, never pastes the rules. Numbers, prices
  and dates are written by `lib/utils/format`, never by `toFixed` in a component.

## Naming

Components PascalCase files, default export; hooks `use*`; utilities kebab/camel files with named exports.

## Scripts

`dev`, `build`, `lint`, `typecheck`, `test` (vitest), `format`, `contracts:sync`.
