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

## Status (2026-12-29, branch `refactor/ui-dedup`, rebased onto main after #45–#53)

Done, one commit each:

- 3 — `styles/mixins.scss`: `dataTable`, `tableWrap`, `numCell`, `num`, `tones`, `note`, `vaultName`, `meterCell`,
  `rowActions`, `clickRow`, `skeleton`, `sortableHead`, `help`; the seven module copies include them (−521 / +261,
  compiled CSS checked rule by rule against the copies).
- 1 — `components/Positions/PositionsTable.tsx`: the vault page, the Hyperliquid page, the studio and the terminal
  (TP/SL and close columns through `extra`, `onPickCoin`, `dense`); strings in a `Positions` namespace. Main's fit
  fix (#52: 8 px cell gaps, figures a step smaller, a 44 px share meter) lives in `Positions.module.scss`, so all
  four places take it.
- 2 — `ui/Tag`: `ModeTag`, `RiskBadge` and the header status pills. The landing keeps its own tag (its tokens).
  `ui/Badge` stays for the admin.
- 4 — `ui/TabBar`: the six underline strips, the market picker's Spot and HIP-3 tabs (#53) among them. `ui/Tabs`
  keeps the segmented control; `OrderTabs` keeps its Pro menu.
- 5 — `ui/EmptyState`: sixteen blocks on five pages; one-line empties inside dense panels stay where they are.
- 6 — `lib/data/fills.ts` `fillsToTradeRows`: the vault page's fallback fills in `TradesTable`.
- 7 — `components/Positions/OrdersTable.tsx`: the vault page's resting orders and the terminal's open orders (the
  terminal's time, type, original size, reduce-only and trigger columns through `detail`, cancel through `extra`,
  `onPickCoin`, `dense`), on the positions table's styles; strings in an `Orders` namespace.
- 8 — `components/KeyFigure` with `KeyStrip`: Factsheet, the Hyperliquid page, Portfolio.
- 9 — `components/VaultBits/VaultName.tsx` over the `vaultName` mixin: the Discover table, the trades, Portfolio
  (twice), the leader's other vaults, Compare, the test cases. The sidebar `VaultRow` (AppShell) is a layout of its
  own (today's figure under the name, the month beside) and stays.
- 10 — `formatCoinAmount`, `formatDateTime`, `formatDate`, `formatDay`, `formatSharePriceValue`,
  `formatFundingRate`, `formatPct`, `formatWholeUsd` at the sites listed above and at the seven date sites; HYPE
  amounts (wallet menu, money panel, finish-with-gas) through `formatCoinAmount`.

Web tree against main: 69 files, +1 973 / −1 941 lines, of which ≈200 are new tests; SCSS −367 net.

Checked after the rebase, what main added since the audit:

- The Discover top frame (#47, `DiscoverTop`): the vault of the week and the month's list are one design of their
  own (a grid of links with a head row, $1,000 figures, the leader's own meter), not a data table; its curated strip
  is the `segmented` mixin. Recent large trades and the vault pages' trades are the shared `TradesTable` (compact
  mode).
- The market picker (#53): its rows are a grid in the terminal's dense type; its `.lev` / `.tag` chips (leverage,
  dex) are 13 px inline chips, not the 20 px uppercase `ui/Tag`. Left with the terminal's `.table` as that design.
- Withdrawals (#49, `WithdrawalsPanel`): a list of bordered rows (amount, owner, state, action), not a table.
- `PriceChart`, `OrderBook`, `MarketBar` keep their decimals-from-tick formatting (theirs); `Sparkline` and
  `ShareChart` round path coordinates, not figures.

Visual differences made by the merges in this pass (before → after):

- Vault page, resting orders: the Factsheet table (12 px gutters, body size) → the positions table's (8 px, caption
  size); columns price, size, notional → size, order value, price (Hyperliquid's order, as the terminal); a perp
  market "BTC-PERP" → "BTC" (as the positions above it), a side "buy" / "sell" → "Long" / "Short" ("Buy" / "Sell"
  for spot pairs, whose market reads as the pair, not "@107"); sizes grouped.
- Terminal, Orders tab: the mono `.table` (sticky 13 px header) → the dense data table its Positions tab uses
  (30 px header, 34 px rows, side bar before the market).
- Studio and terminal positions tables: the vault page's fit fix applies (8 px gutters, caption-size figures, 44 px
  share meter; the meter was 56 px).
- Compare column heads: 26 px ink and 10 px gap → 24 px and 13 px; the head keeps a 170 px minimum (was 150).
- A tag beside a vault name (the leader's other vaults, the trades): gap 10 / 13 px → 9 px.
- Lock-until moments (ticket, outside funds) and the money panel's times: "12/12/2026, 14:03:27" → "12 Dec,
  14:03:27". The other date sites print what they did ("12 Dec 2026", "12 Dec").
- HYPE in the wallet menu: three fixed decimals → up to four, grouped; the money panel's HYPE: four fixed → up to
  four.

Left for a next pass:

- 6 — the terminal's trade history onto `TradesTable` once it has a fee column and an explorer link per row; the
  terminal's history and balances still use its own `.table` style.
- 8 — the studio's KPI cards (`Studio .kpis/.kpi`) are a second key-figure design to decide on.
- `HyperliquidVaultView.module.scss` `.grid .keys dd:not(.ks)` names a class of another module (`.ks` is local to
  the key strip), so that selector matches every `dd`; found while moving the strip, not changed.
- Found on the way: `TradesTable` now shows "—" for a row without a time (devnet fills).

## Design system (2026-12-29, branch `feat/design-system`, on #55 and #56)

The create flow (#56) brought richer pieces than the app had: a card with the vault's art, a card that folds, card
radios, a dot-matrix slider, a list of what the wallet will ask. This pass promotes them into `web/ui/` as variants of
one component each, moves the two sources of truth that were typed twice (the faces, the ink colours) into one, and
changes nothing on screen except two greys (below).

### Fonts

- `app/fonts.ts` is the one declaration of the product's faces (Hanken Grotesk, DM Mono), as `--font-sans` and
  `--font-mono`; styles read them as `variables.$fontSans` and `$fontMono` (the app's `--app-mono` is `$fontMono`).
  `$fontBody` stays the body face the font setting changes; `$fontCode` is the system monospace for keys and hashes.
- The share card's pictures (`app/og`, `lib/share/paint.ts`) read one face map, `lib/share/faces.ts` (family, weight,
  TrueType file, CSS variable). The faces' ascenders, descenders and advance widths are no longer typed by hand:
  `npm run fonts:sync` (`scripts/sync-fonts.mjs`, a 40-line TrueType reader: `head`, `hhea`, `hmtx`, `cmap` format 4)
  writes `lib/share/faces.generated.ts` from `assets/fonts/*.ttf`; `lib/share/card.test.ts` fails when the two
  disagree. `lib/share/advances.ts` is gone; the letter patterns it held are `lib/share/letters.ts`.

### Tokens

- `lib/design/tokens.ts` holds the colours both code and styles paint with: the ink art's paper and inks (`INK`), the
  app shell's sheet and default text colours (`SHELL`), the landing band's near-black (`BAND_INK`) and the share
  card's two looks (`CARD_THEMES`). `npm run tokens:sync` writes `styles/tokens/_ink.scss` (`$inkPaper`,
  `$shellText`…), which `variables.scss` forwards; `lib/design/tokens.test.ts` fails when the file is behind.
  `lib/art/inkArt.ts`, `components/Landing/InkBand.tsx`, `lib/share/card.ts` and the AppShell's `--ink-*`,
  `--color-text`, `--color-text-muted`, `--color-positive`, `--color-negative` read from it.
- Two greys that had drifted from the tokens (before → after): the night card's dim text `#a3a9ae` → `#9ba1a6` (the
  shell's muted text); the paper card's dim text `#5a6070` → `#5a6276` (`$inkMuted`).

### Components and their variants

| Component                                              | Variants                                                                                                                                                                                                                                                                                     | Was                                                                                                                                                             |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ui/Card`                                              | `plain` (glass panel, title row), `bare`, `block` (bordered surface; `data-closed` tints the border under the pointer), `look` (accent rule along the top, `accent`), `ink` (the vault's art under its content, `art` slot; `--card-ink-height` sets its height)                             | `CreateVaultForm/Block.module.scss` `.card`, `VaultCreated.module.scss` `.look`, `Hero.module.scss` `.hero .inner`                                              |
| `ui/Tag`                                               | `tag` (tones `neutral accent up warn down info danger`), `term` (hairline chip of a vault's term; `on`, `onInk`)                                                                                                                                                                             | `Hero.module.scss` `.chips li`, `Customization.module.scss` `.tags span`                                                                                        |
| `ui/Choice` + `Choices`                                | `card` (the whole card the radio; title, meter, note, last line, `warn`, `disabled`; `wide` for two), `row` (words in a segmented strip)                                                                                                                                                     | `CreateVaultForm/Choice.tsx`, `ShareCard`'s format and look buttons                                                                                             |
| `ui/Range` + `RangeField`                              | the dot-matrix slider (marks, a picture on the bar, `disabled`); `RangeField` adds the bordered field with name and editable value                                                                                                                                                           | `ui/Slider` (deleted), `ui/AmountSlider`'s own track (AmountSlider stays as the amount adapter over Range)                                                      |
| `ui/DotBar/DotColumns`                                 | columns of dots, each a list of segments (row span, colour property, alpha); the composition lays figures over it                                                                                                                                                                            | `CreateVaultForm/YearChart`'s drawing (YearChart keeps the year's arithmetic and the scale)                                                                     |
| `ui/Steps`                                             | `numbered` (a number in a ring, a `CheckIcon` once done, `!` when halted), `checklist` (a dot that fills, a spinner while `busy`, number, name and `status` on one line, children under it)                                                                                                  | `CreateVaultForm/Confirmations` list, `VaultReadiness/SetupSteps` list                                                                                          |
| `components/Positions` `PositionsTable`, `OrdersTable` | `page` (the vault pages' data table: share meter, sorting, two-line margin and PnL), `terminal` (the trading screen's dense table as before #54: one line per figure, coin button with its side's edge, no share, no sort; `columns.ts` lists both, `columns.test.ts` guards the terminal's) | `dense` and `detail` flags                                                                                                                                      |
| `ui/CheckIcon`                                         | —                                                                                                                                                                                                                                                                                            | the text "✓" in `Confirmations`, `SyncStatus`, `HowItWorks/ModeCompare` (the `content: '✓'` in two stylesheets stays: a pseudo-element cannot hold a component) |

The segmented strip mixin (`styles/mixins.scss` `segmented`) takes what a segment is, a button or a label, so the
radio strip of `ui/Choice` and the button strips are one drawing. The terminal's dense table is two mixins
(`terminalTable`, `terminalCoin`) shared by its history and balances tables.

When to add a variant and when a component: a variant when it is the same thing in another place or state (a card
with a frame or without, a slider with or without its field, a list of steps planned or in progress); a component
when the thing is different (a tag is not a chip of terms until it shares the chip's geometry and tones, so `term`
is a variant with its own class, not a tone). A feature keeps its own layout module for what is only its own (the
block's folding row, the year chart's scale) and composes the `ui` piece inside it.

Not done, on purpose: `ui/CoinIcon` in the shared tables (positions, orders, trades, the market bar and selector).
The tables show no market pictures today, so adding them is a visible change, and the rows carry no market list to
name the pictures by (`coinIconNames` needs the markets and the spot-to-perp map); left for a pass that decides the
look of the lists.
