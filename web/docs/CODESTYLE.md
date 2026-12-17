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
app/[locale]/            pages: / (vaults), /create, /vault/[address], /vault/[address]/trade,
                         /vault/[address]/welcome (showcase)
components/{Name}/       {Name}.tsx + {Name}.module.scss — features
ui/{Name}/               primitives: Button, Card, Input, Tabs, Stat, Badge
lib/
  config/                network.ts (chain, USDC, deployment), wagmi.ts
  contracts/             index.ts + generated/ (from Foundry, do not edit)
  hooks/                 useVault, useVaults, useVaultActions, useTx, useCoreAccount, useMarkets, useMarketData…
  hyperliquid/           SDK clients, API-key storage, order precision
  types/                 zod schemas + domain types (vault.ts, market.ts)
  utils/                 format.ts, api.ts json<T>()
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
- Styling: SCSS modules, `@use '@/styles/variables'`, `clsx`; dark palette tokens only from `variables.scss`.

## Naming

Components PascalCase files, default export; hooks `use*`; utilities kebab/camel files with named exports.

## Scripts

`dev`, `build`, `lint`, `typecheck`, `test` (vitest), `format`, `contracts:sync`.
