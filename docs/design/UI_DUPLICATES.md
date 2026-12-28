# UI duplicates

An audit of the places where the site draws the same kind of thing with separate code (state on 2026-12-28, branch
`refactor/ui-dedup`, after the richer positions table and the large-trades feed landed). Ordered by what a visitor
notices first. Line counts are what the duplicate costs today; "removable" is what a merge takes out, after the
shared component is written.

The rule that falls out of it: one component per thing, in `web/ui/` when it knows nothing about vaults (a tag, a
tab strip, an empty state, a table's styles) and in `web/components/<Shared>/` when it does (positions, trades).
Differences are props, never a second copy.

## 1. Positions tables (four looks for one thing)

| Where                                 | Code                                                                                                                                                          | Columns                                                                                                                                                                   | Look                                                                           |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Vault page and Hyperliquid vault page | `components/Factsheet/PositionsTable.tsx` (150 lines), styles in `Factsheet.module.scss` (`.coinCell`, `.lev`, `.sub`, `.sortable`, `.dcellTight`, ≈70 lines) | coin + leverage, dex, size, notional, share meter, entry, mark, liq., margin (cross/isolated), funding, PnL + ROE; sortable headers                                       | 36 px header, 44 px rows, side bar before the coin                             |
| Terminal, Positions tab               | `components/TradeTerminal/TerminalAccount.tsx` 156–318 (≈160 lines) + `TradeTerminal.module.scss` `.table`, `.coin`, `.longEdge`, `.shortEdge` (≈45 lines)    | coin + leverage (a button that picks the market), size, value, entry, mark, PnL (ROE inline), liq., margin, funding, TP/SL, Limit / Market close, Close all in the header | dense mono, sticky header, no share column, no sort, own `num()` formatter     |
| Studio, Trading section               | `components/Studio/StudioTrading.tsx` 141–182 (≈42 lines)                                                                                                     | market, side word, raw size, notional, share meter, PnL                                                                                                                   | 34 px header, 40 px rows; no leverage, entry, mark, liq., margin, funding, ROE |
| Portfolio                             | none: its table is holdings (vault, deposited, value, allocation, result, withdrawable), not positions                                                        |                                                                                                                                                                           |                                                                                |

Keep: the Factsheet table (the newest, the full column set, sortable, accessible headers with `aria-sort`). Merge: move
it to `components/Positions/PositionsTable.tsx` with props for what differs: `coin` render (the terminal's pick
button), `extra` columns (TP/SL, actions) and `headerAction` (Close all); `dense` for the terminal's geometry. The
Studio and the terminal then show the same columns as the vault pages. Removable: ≈200 lines of TSX, ≈45 of SCSS.

## 2. Tags: mode, status, risk, side (five tag styles)

| Where                                                                                            | Code                                                                                                                      | What it shows                                          |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| App pages (Discover, Portfolio, Factsheet, Studio, Compare, Trades, Hyperliquid view, TestCases) | `components/VaultBits/VaultBits.tsx` `ModeTag`, `VaultBits.module.scss` `.tag .api .you` (≈25 lines)                      | Public / API / Hyperliquid / Your vault                |
| Landing (hero table, all-vaults table, terms)                                                    | `components/Landing/VaultCells.tsx` `ModeTag` (20 lines), `Landing.module.scss` `.tag .tagApi .tagStopped` (≈30 lines)    | Public / API + Stopped, own strings (`Landing.mode.*`) |
| Vault page and Hyperliquid view header                                                           | `Factsheet.module.scss` `.pill .pillStop` (≈20 lines), used in `Factsheet.tsx` 191 and `HyperliquidVaultView.tsx` 230–242 | Live / Stopped, Open / Closed / Deposits off           |
| Admin                                                                                            | `ui/Badge/Badge.tsx` (6 tones, 45 lines of SCSS)                                                                          | owner, paused                                          |
| Showcase                                                                                         | `VaultShowcase.module.scss` `.tag .danger`                                                                                | stopped                                                |
| Trades                                                                                           | `Trades.module.scss` `.mark`                                                                                              | liq. / TWAP marks                                      |
| Terminal, order form                                                                             | `OrderForm.module.scss` `.pill` (margin mode, leverage), `VaultHeader/ModePill` (mode with a popover)                     |                                                        |

Keep: the VaultBits tag (small caps mono, chip radius; the one on every app list) as the family's base, with tones
`neutral | warn | danger | info | accent`. Merge: `ui/Tag/Tag.tsx`; `ModeTag` and the header status pill become
uses of it; `ModeTag` grows a `stopped` flag for the landing. The landing is a separate design on purpose
(`docs/design/APP_MAP.md`): its tag keeps its colours through the landing's tokens but through the same component.
Badge stays for the admin (another tone set) until the admin is redesigned. Removable: ≈60 lines.

## 3. Table styles (nine copies of one table)

The same `.tw` (overflow wrapper) and `.tbl` block (36 px header in the faint colour, 2XS medium labels, 44 px rows,
hairline borders, first column flush left, last flush right, right-aligned `.n` numbers in the mono face) is pasted
into:

| Module                                       | Lines | Drift                                                 |
| -------------------------------------------- | ----- | ----------------------------------------------------- |
| `Factsheet.module.scss` 518–566              | 48    | — (the reference)                                     |
| `Discover.module.scss` 913–977               | 64    | adds sortable header buttons                          |
| `Trades.module.scss` 45–95                   | 50    | adds `time` colour; `.n` without the mono face        |
| `Portfolio.module.scss` 126–170              | 44    | rows 48 px                                            |
| `Studio.module.scss` 183–230                 | 47    | header 34 px, rows 40 px, 10 px cell padding          |
| `TestCases.module.scss` 49–80                | 31    | rows top-aligned, 10 px padding                       |
| `Compare.module.scss` 57–89                  | 32    | a key-value grid, different on purpose                |
| `TradeTerminal.module.scss` 333–357 `.table` | 25    | dense mono with a sticky header, different on purpose |
| `Landing.module.scss` 476–533 `.table`       | 57    | landing tokens, different on purpose                  |

Beside the table, the same helper classes in each module: `.up`/`.dn` (13 modules, some as `.down`), `.n` (7),
`.num`/`.mono` (8), `.note` (6), `.vn` vault-name cell (Discover, Trades, Portfolio, Factsheet, Compare, TestCases,
≈25 lines each), `.dcell` meter cell (Factsheet, Portfolio, 24 lines each), `.rowActs` (Discover, Portfolio),
`.click` row hover (Discover, Trades), `.sk` skeleton (Discover, Trades).

Keep: the Factsheet block. Merge: mixins in `styles/mixins.scss` (`dataTable($row, $head)`, `num`, `tone`,
`vaultName`, `meterCell`, `clickRow`, `skeleton`), each module including them instead of its copy, so a row height
or a header colour changes in one place. Removable: ≈350 lines of SCSS.

## 4. Underline tab strips (six hand-rolled copies, one primitive unused)

| Where                                    | Code                                                                                                          | Height, active colour                                                |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Vault page                               | `FactsheetTabs.tsx` 75–92 + `Factsheet.module.scss` `.tabs` 465–496 (33)                                      | 42 px, text colour                                                   |
| Hyperliquid vault page                   | `HyperliquidVaultView.tsx` 283–299 (reuses `fs.tabs`)                                                         | 42 px, text colour                                                   |
| Terminal account                         | `TerminalAccount.tsx` 145–165 + `TradeTerminal.module.scss` `.accountTabs .accountTab .accountTabActive` (27) | 34 px, accent                                                        |
| Deposit / withdraw ticket                | `Ticket.tsx` 89–108 + `Ticket.module.scss` `.ttabs` (30)                                                      | 46 px, accent, two equal halves                                      |
| Order book                               | `OrderBook.tsx` 97–112 + `OrderBook.module.scss` `.tabs .tab .active` (25)                                    | 36 px, accent, equal halves                                          |
| Market selector                          | `MarketSelector.tsx` 144–160 + `MarketSelector.module.scss` `.tabs .tab .tabActive` (24)                      | 32 px, accent                                                        |
| Order form type tabs                     | `OrderForm/OrderTabs.tsx` + `.typeTabs` (25)                                                                  | 30 px, accent; has the Pro menu, stays                               |
| `ui/Tabs/Tabs.tsx` `variant="underline"` | 44 px, accent, sliding indicator                                                                              | nobody uses it; `segmented` is used by MarketPicker and WrapperPanel |

Segmented strips already share `mixins.segmented` (Discover periods and curated tabs, Studio, Factsheet chart).

Keep: one accessible strip (`role="tablist"`, `role="tab"`, `aria-selected`, an `aria-label`). Merge: `ui/TabBar/TabBar.tsx`
with `options` (label, optional count or extra), `size: 'regular' | 'dense'` and `fill` for the equal-halves
cases; the active colour is the accent everywhere (five of six use it). Removable: ≈140 lines of SCSS, ≈90 of TSX.

## 5. Empty and loading states

The block `<div className={styles.empty}><h3>…</h3><p>…</p></div>` with the same style (centred, 40 px padding,
muted text, M-size title) is written in `Factsheet.module.scss` 453–463, `Discover.module.scss` 529–545,
`Studio.module.scss` 342–352 (18 px padding), `TestCases.module.scss` 27–40 (adds a card border),
`Portfolio.module.scss` `.gate` (card), and used in 16 places: FactsheetTabs ×3, HyperliquidVaultView ×6,
StudioOverview ×3, StudioTrading, Discover ×2, TestCases, Portfolio ×2, Factsheet chart. Single-line versions
differ again: `TradeTerminal .emptyRow`, `OrderBook .empty`, `MarketSelector .empty`, `MarketPicker .empty`,
`Landing .emptyRow`, `Discover .topNone`. Loading reads as `<p className={styles.note}>Reading…</p>` in some places
and as the empty block with a loading title in others.

Keep: the Factsheet block. Merge: `ui/EmptyState/EmptyState.tsx` (`title`, children, `card` for the bordered
variant); the single-line ones keep their own padding (they sit inside dense panels). Removable: ≈50 lines of SCSS,
≈60 of TSX.

## 6. Trades and fills lists

`components/Trades/TradesTable.tsx` (267 lines) is already one component for the Discover feed, the vault page's
Activity tab and the Hyperliquid vault's Trades tab (an adapter per source in `lib/data`). Two lists of fills stay
apart:

| Where                                     | Code                                      | Columns                                                                           |
| ----------------------------------------- | ----------------------------------------- | --------------------------------------------------------------------------------- |
| Vault page, Activity, without the indexer | `FactsheetTabs.tsx` 186–226 (≈40 lines)   | market, direction, notional, when (a raw `toLocaleString`)                        |
| Terminal, Trade history                   | `TerminalAccount.tsx` 379–436 (≈58 lines) | time (explorer link), coin button, direction, price, size, value, fee, closed PnL |

Merge: an adapter `fillsToTradeRows` (`lib/data/fills.ts`) so the vault page's fallback shows the fills in the same
TradesTable as the indexed trades (class from the direction, notional = price × size, no share). The terminal's
history keeps fee and the explorer link: it moves onto the shared table styles but stays its own list until the
TradesTable grows a fee column. Removable: ≈40 lines.

## 7. Order lists

`Factsheet/HoldingsTables.tsx` 62–95 (resting orders: market, side, price, size, notional) and
`TerminalAccount.tsx` 320–377 (open orders with cancel: time, type, market, direction, size, original size, value,
price, reduce-only, trigger, cancel). Same data (`CoreOrderView`). Merge later into one `OrdersTable` with a
`compact` column set and optional `onCancel`; ≈35 lines removable. Not done in this pass.

## 8. Key-figure strips

Three looks: `Factsheet .kstrip` + `KeyFigure` (a `<dl>` with a rule above and below, mono L-size values, shared
with the Hyperliquid view), `Portfolio .kpis` (the same `<dl>` written again, ≈40 lines of SCSS + 20 of TSX),
`Studio .kpis/.kpi` (bordered cards). Merge: Portfolio uses `KeyFigure` and the `kstrip` mixin; the Studio cards
are a second design to decide on. ≈50 lines removable. Not done in this pass.

## 9. Vault rows and cards

The "ink + name + leader + mode tag" cell is written in Discover `VaultTable`, `TradesTable`, Portfolio (twice),
FactsheetTabs Leader, Compare, TestCases and the sidebar `VaultRow` (AppShell 409–449), each with its own `.vn`
SCSS. `VaultCard` (Discover, 400 lines) is used by the grid, the curated strip and the phone deck already. Merge:
`components/VaultBits/VaultName.tsx` (ink, name, a second line) over the `vaultName` mixin; ≈120 lines removable.
Styles merged in this pass (mixin), the component is left for the next.

## 10. Formatting done inline

`lib/utils/format.ts` has the formatters; these places format by hand (`.toFixed`, `toLocaleString`):

- coin sizes: `PositionsTable` 90 (`maximumSignificantDigits: 6`), `TerminalAccount` `num()` (4 decimals),
  `HoldingsTables` 52 (6 decimals), `StudioTrading` 160 (raw number);
- ROE: `TerminalAccount` 228 `(p.roe * 100).toFixed(1)` beside `formatSignedFraction`;
- share price `$x.xxxx` from a number: `Landing/VaultCells` 49, `Factsheet/HistoryChart` 16, `ShareChart` 64;
- percent change: `MarketSelector` 209, 217, `MarketBar` 93, 111, `FavoritesBar` 51 (`formatPct` exists);
- times: `TerminalAccount` `clock()`, `FactsheetTabs` 203, `Ticket` 392, `OutsideFunds` 96, `MoneyPanel` 43,
  `StudioSettings` 67, `ApiKeyPanel` 63, `SuspicionNotice` 17, `TraderKeyBar` 57: six spellings of a date;
- HYPE amounts: `FundWallet` 20 and `Ticket/GasNotice` 16 each make the same `Intl.NumberFormat`;
- percents from bps or fractions: `CreatePreview` 67, `TermsPreview` 23, `EmergencyPanel` 125, `OrderSummary` 96.

Merge: `formatCoinAmount`, `formatSharePriceValue`, `formatDateTime`, `formatDate`, `formatHype` in
`lib/utils/format.ts` with tests; the callers above use them. The chart axes (`PriceChart`, `OrderBook` price
steps) keep their decimals-from-tick formatting, which is theirs. ≈30 lines removable, and one spelling of each.

## Totals

Removable in all: ≈1 100 lines (≈600 SCSS, ≈500 TSX), against ≈350 new lines of shared components, mixins and tests.
Order of work: 3 (styles, the base for the rest), 1, 2, 4, 5, 6, 10; then 7, 8, 9 in a next pass.

## Status (2026-12-28, branch `refactor/ui-dedup`)

Done, one commit each:

- 3 — `styles/mixins.scss`: `dataTable`, `tableWrap`, `numCell`, `num`, `tones`, `note`, `vaultName`, `meterCell`,
  `rowActions`, `clickRow`, `skeleton`, `sortableHead`, `help`; the seven module copies include them (−521 / +261,
  compiled CSS checked rule by rule against the copies).
- 1 — `components/Positions/PositionsTable.tsx`: the vault page, the Hyperliquid page, the studio and the terminal
  (TP/SL and close columns through `extra`, `onPickCoin`, `dense`); strings in a `Positions` namespace.
- 2 — `ui/Tag`: `ModeTag`, `RiskBadge` and the header status pills. The landing keeps its own tag (its tokens).
  `ui/Badge` stays for the admin.
- 4 — `ui/TabBar`: the six underline strips. `ui/Tabs` keeps the segmented control; `OrderTabs` keeps its Pro menu.
- 5 — `ui/EmptyState`: sixteen blocks on five pages; one-line empties inside dense panels stay where they are.
- 6 — `lib/data/fills.ts` `fillsToTradeRows`: the vault page's fallback fills in `TradesTable`.
- 8 — `components/KeyFigure` with `KeyStrip`: Factsheet, the Hyperliquid page, Portfolio.
- 10 — `formatCoinAmount`, `formatDateTime`, `formatSharePriceValue`, `formatFundingRate`, `formatPct` at the sites
  listed above.

Web tree: 54 files, +1 545 / −1 642 lines, of which ≈190 are new tests; SCSS −352 net.

Left for a next pass:

- 7 — one `OrdersTable` for `HoldingsTables` and the terminal's open orders (with cancel).
- 6 — the terminal's trade history onto `TradesTable` once it has a fee column and an explorer link per row; the
  terminal's orders, history and balances still use its own `.table` style.
- 9 — a `VaultName` component over the `vaultName` mixin (eight hand-written ink + name cells, the sidebar row).
- 8 — the studio's KPI cards (`Studio .kpis/.kpi`) are a second key-figure design to decide on.
- Dates: `Ticket`, `OutsideFunds`, `MoneyPanel`, `StudioSettings`, `ApiKeyPanel`, `SuspicionNotice`, `TraderKeyBar`
  still spell their own `toLocaleDateString`; `formatDateTime` / a `formatDate` can take them.
- `HyperliquidVaultView.module.scss` `.grid .keys dd:not(.ks)` names a class of another module (`.ks` is local to
  the key strip), so that selector matches every `dd`; found while moving the strip, not changed.
- Found on the way: `TradesTable` now shows "—" for a row without a time (devnet fills).
