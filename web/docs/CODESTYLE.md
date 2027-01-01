# TypeScript / Next.js — Code Style (OpenVaults web)

> Inherits the engineering rules in `../../CONTRIBUTING.md`. Adds the TypeScript and Next.js rules.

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
app/fonts.ts             the product's two faces (next/font), the only place that names them
assets/fonts/            the same faces as TrueType, for the pictures; their measures are generated (fonts:sync)
components/{Name}/       {Name}.tsx + {Name}.module.scss — features; AppShell/appPaths.ts holds the app's routes
ui/{Name}/               primitives: Button, Card, Input, Tabs (segmented), TabBar (underline), Tag, EmptyState, Badge,
                         DotBar, Range, Choice, Steps, Confirm… (the design system, web/docs/UI_DUPLICATES.md)
lib/
  config/                network.ts (chain, USDC, deployment, explorerUrl), constants.ts (site values), wagmi.ts
  contracts/             index.ts + generated/ (from Foundry, do not edit; constants.ts has every contract constant)
  design/                tokens.ts: the colours code and styles share (ink art, app shell sheet, share card looks);
                         styles/tokens/_ink.scss is written from it (tokens:sync)
  data/                  every vault read and the one indexer-else-direct fallback: entities, resolver, the indexer and
                         direct sources (direct/: the direct reads made into VaultRecord, VaultStats, VaultDetail),
                         useVaults/useVault/useFills (records), useVaultStats, the vault-detail hooks; import @/lib/data
  create/                the create form's rules and the plain flows of a creation (createFlow.ts) and a draft (draftFlow.ts)
  hooks/                 useVaultContract (contract reads), useVaultList, useLiveFills, useVaultActions, useTx, useCoreAccount…
  share/                 the share card: its words and layout (card.ts), its faces (faces.ts, faces.generated.ts),
                         drawn by app/og on the server and by components/ShareCard in the browser (paint.ts)
  hyperliquid/           SDK clients, API-key storage, order precision
  types/                 zod schemas + domain types (vault.ts with the create limits, market.ts with asset ids)
  utils/                 format.ts (units and display), address.ts, motion.ts
  vaults/                pure rules and math only: vault math shared with the contracts (math.ts, quotes.ts), the
                         contract's read shape (contract.ts), the figures the pages show (stats.ts, discover.ts,
                         studio.ts, hyperliquid.ts), each with a vitest file
i18n/                    next-intl: locales.ts, routing.ts, request.ts, messages.json (English only)
styles/                  variables (forwards tokens/_ink.scss), mixins, reset, shared.module.scss
```

## Patterns

- Pages are server components that read `params` and render one client feature component.
- **Chain reads**: wagmi `useReadContract(s)` in `lib/hooks`; components never call viem directly.
- **Chain writes**: only through `useVaultActions` / `useTx` (send → receipt → invalidate queries).
- **Hyperliquid**: `getInfoClient()` / `getSubscriptionClient()` singletons; the API key lives in `agentKey.ts`.
- **Prices and sizes** for orders go through `lib/hyperliquid/precision.ts` (tick/lot rules, 1e8 CoreWriter units).
- Forms: react-hook-form + zod, schemas in `lib/types/`, mirroring contract validation.
- Styling: SCSS modules, `@use '@/styles/variables'`, `clsx`; colours only from tokens (`variables.scss`, the app
  theme's `--app-*` properties). A colour that code paints with too (a canvas, the server picture) lives in
  `lib/design/tokens.ts` and reaches the styles through `npm run tokens:sync`. Faces: `$fontSans` and `$fontMono`
  (`--font-sans`, `--font-mono` from `app/fonts.ts`); `$fontBody` is the body face the font setting may change;
  `$fontCode` the system's monospace, for keys and hashes only.
- Contract values (limits, bps caps, offsets) come from `lib/contracts/generated/constants.ts` or a live factory read
  (`limits()`, `tunables()`), never a literal; units are named at the boundary (`usdcToNumber`, `sharesToNumber`,
  bps vs tenths of a bp).
- A formula or format used by two components goes to `lib/vaults` or `lib/utils` with a test, not into either one.
- One component per thing (`web/docs/UI_DUPLICATES.md`): a tag is `ui/Tag`, a tab strip `ui/TabBar`, an empty
  block `ui/EmptyState`, a card `ui/Card`, a slider `ui/Range`, a card radio `ui/Choice`, a list of steps `ui/Steps`,
  a positions or orders table `components/Positions`, a trades list `components/Trades`, a key-figure strip
  `components/KeyFigure`, a vault's ink-and-name cell `components/VaultBits/VaultName`. A second look of the same
  thing is a `variant` of that component, never a second component; a feature's own layout around it stays in the
  feature's module. Data
  tables, numeric cells, tones and vault-name cells come from the mixins in `styles/mixins.scss` (`dataTable`,
  `numCell`, `tones`, `vaultName`, `meterCell`…); a module includes them, never pastes the rules. Numbers, prices
  and dates are written by `lib/utils/format`, never by `toFixed` in a component.

## Naming

Components PascalCase files, default export; hooks `use*`; utilities kebab/camel files with named exports.

## Scripts

`dev`, `build`, `lint`, `typecheck`, `test` (vitest), `format`, `contracts:sync`, `design:check`, `fonts:sync` (after a
font file changes: `lib/share/faces.generated.ts`), `tokens:sync` (after `lib/design/tokens.ts` changes:
`styles/tokens/_ink.scss`); a test fails when either generated file is behind.
