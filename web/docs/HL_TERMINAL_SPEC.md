# Hyperliquid terminal: what every control does (reference for our terminal)

Observed on app.hyperliquid-testnet.xyz (and read-only on mainnet), 2026-12-27, desktop 1600×1000. Nothing was
submitted: no order, close, transfer or signature. This is a behaviour reference, not a copy of their design: our
terminal keeps its own look and copy.

## Layout

- Top bar: market selector (coin + "-USDC", max leverage chip), then Mark, Oracle, 24h change, 24h volume, open
  interest, funding / countdown.
- Left: chart area with tabs Chart | Funding; under it the account tabs.
- Middle: Order Book | Trades tabs.
- Right: order ticket; under it account equity / perps overview; Deposit, Perps ⇄ Spot, Withdraw.

## Order ticket (right column)

### Margin mode, leverage, account mode (three buttons on top: Cross | 20x | Unified)

- **Leverage (20x)** opens a modal "Adjust Leverage": one line on what it controls ("Control the leverage used for BTC
  positions. The maximum leverage is 40x."), the max position size at the chosen leverage ("…max position size for
  20x leverage on BTC is $50,000"), a slider 1…max with a numeric input + "x", a confirm button, and a red warning
  that higher leverage raises liquidation risk. Close × top right.
- **Margin mode (Cross)** opens "BTC-USDC Margin Mode": two radio cards, Cross ("all cross positions share the same
  cross margin as collateral; on liquidation the cross balance and other cross positions may be forfeited") and
  Isolated ("restrict the margin allocated to each position; liquidated when its margin ratio reaches 100%; margin
  can be added or removed"), then a confirm button. Our vaults: a public vault forces cross (orders go through the
  contract); show the mode read-only with the reason; API vaults may switch.
- **Account type (Unified)**: Unified / Portfolio margin / Manual. Not relevant to vaults (their accounts stay in
  Standard); do not offer it.

### Order types

Tabs Market | Limit | Pro ▾. Pro menu: Chase, Scale, Stop Limit, Stop Market, Take Limit, Take Market, Trailing Stop,
TWAP, "Learn more". The chosen Pro type replaces the "Pro" label on the third tab.

Common block for every type: Buy / Long | Sell / Short toggle (colours switch), "Available to Trade" (USDC),
"Current Position" (coin), Size field with unit dropdown (coin | USDC), a 0–100 % slider with 5 detents and a % input
synced both ways, Reduce Only checkbox, then the submit button (label depends on side/type), then a summary block:
Liquidation Price, Order Value, Margin Required, Slippage (market: "Est: x% / Max: y%", editable), Fees
("taker / maker").

| Type                             | Fields                                                                                                                                                   |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Market                           | Size, slider, Reduce Only, TP/SL checkbox; slippage line editable (max %)                                                                                |
| Limit                            | Price (USDC) with a "Mid" button that fills the mid price; Size; slider; Reduce Only; TIF dropdown GTC / IOC / ALO; TP/SL checkbox                       |
| TP/SL (checkbox on Market/Limit) | expands two rows: TP Price + Gain (% / $ dropdown), SL Price + Loss (% / $ dropdown); either side optional                                               |
| Chase                            | live "Chase Price" (follows best bid/ask), Size, slider, Reduce Only, "Max Chase Distance" checkbox (reveals a distance input)                           |
| Scale                            | Size, slider, Start (USDC), End (USDC), Total Orders, Size Skew (default 1.00), Reduce Only, TIF; summary shows Start, End, Order Value                  |
| Stop Limit                       | Trigger Price, Price (with Mid), Size, slider, Reduce Only                                                                                               |
| Stop Market / Take Market        | Trigger Price, Size, slider, Reduce Only (market on trigger)                                                                                             |
| Take Limit                       | Trigger Price, Price, Size, Reduce Only                                                                                                                  |
| Trailing Stop                    | Retracement (value + unit dropdown %/$) with quick 5% / 10% chips, Size, slider, Reduce Only, "Activation Price" checkbox                                |
| TWAP                             | Total Size, slider, Running Time (5m–7d) as Day(s) / Hour(s) / Min(s) (default 30 min), Randomize, Reduce Only, Advanced Settings; summary shows Runtime |

Hints: dotted-underlined labels (TIF, Retracement, Activation Price, Liquidation Price, Fees) have tooltips.

### Interactions that fill the ticket

- Clicking a price row in the order book puts that price into the Limit price field (and switches to it if a
  price field exists). Clicking a size fills the size (to verify).
- "Mid" fills the current mid.

## Order book

- Header: Order Book | Trades tabs; kebab menu → layout Tab / Stacked / Large.
- Under it: price grouping dropdown (1, 2, 5, 10, 100, 1,000 for BTC: tick multiples), unit dropdown (BTC | USDC) for
  the size/total columns.
- Columns Price, Size (coin), Total (cumulative); depth bars behind rows (red asks above, green bids below); a
  Spread row between with absolute and % spread.

## Chart (TradingView Advanced Charts)

- Toolbar: intervals (5m, 1h, D + dropdown with all), chart type, Indicators, screenshot, fullscreen.
- Legend: symbol · interval · venue, live dot, O/H/L/C and change (abs and %).
- Crosshair: dashed lines; the price at the cursor in a label on the right axis and the time on the bottom axis
  ("24 Dec '26 02:00").
- Right-click menu: Reset chart view, **Copy price <value>** (price at the cursor), Paste, Lock vertical cursor line by
  time, Remove drawings, Remove indicators, Hide marks on bars, Settings….
- Left drawing toolbar: cursor/crosshair, trend line, horizontal/channel tools, patterns, fib/gann, brush, text,
  icons, **Measure (ruler)**, zoom, magnet, lock, hide, remove.
- **Measure**: click a start point, move: a box shows "Δprice (Δ%) , Δticks", "N bars, duration", "Vol" — this is the
  "deviation" tool the owner wants.
- Bottom: ranges 5y 1y 6m 3m 1m 5d 1d, a date-range picker, the UTC clock, and price scale modes % / log / auto.
- Volume pane with SMA.
- Our options: TradingView's Advanced Charts library is licensed (free for public web apps on application, not open
  source); lightweight-charts (Apache-2.0) has crosshair/price labels but no drawing tools — measure, copy price,
  order/position lines would be ours to build. Decide before building.

## Account tabs (under the chart)

Balances (n) | Positions | Outcomes | Open Orders | TWAP | Chase | Trade History | Funding History | Order History, with
Side and Market filters on the right.
Positions columns: Market, Size, Position Value (sortable), Entry Price, Mark Price, PNL (ROE %), Liq. Price, Margin,
Funding, Close All (header action), TP/SL.

### Position row actions

Row: Market + leverage chip (e.g. "ETH 5x"), Size (coloured by side), Position Value, Entry, Mark, PNL (ROE %) with a share
icon, Liq. Price, Margin (value + "(Cross)"), Funding, then actions **Limit · Market · Trailing · Reverse**, and
TP/SL ("-- / --" with a pencil).

- **Limit** → modal "Limit Close": one line "This will send an order to close your position at the limit price.";
  Price (USDC) with Mid and a type dropdown (Limit); **Size prefilled with the whole position** (in USDC, unit
  dropdown), a slider at 100 % and a % input; Confirm. Changing the slider closes part of the position.
- **Market** → market close (confirmation not opened here on purpose).
- **Trailing** → trailing stop for the position (not opened).
- **Reverse** → flips the position (not opened).
- **TP/SL pencil** → modal "TP/SL for Position": Market, Position (size), Entry Price, Mark Price; TP Price + Gain
  (% / $), SL Price + Loss (% / $); "Configure Amount" (partial size) and "Limit Price" checkboxes; Confirm; a note
  that by default TP/SL apply to the whole position, cancel when it closes, and fire market orders.
- Header "Close All" closes every position (not opened).

### Chart overlays for the account

- Position line at the entry price, dashed, with a label "PNL <±$> | <size>" at the left; the
  mark price label on the axis.
- Fill markers on candles (B / S bubbles) at the trade times.
- Open orders and TP/SL appear as draggable lines (to verify with an open order; not created here).

## What our terminal should copy (priority)

1. Position row actions: Limit close popover with the size prefilled and a % slider; TP/SL modal; market close with
   confirmation; partial close.
2. Chart: crosshair with price/time labels, right-click "Copy price", a measure tool (Δprice, Δ%, bars, time),
   position/entry line with PnL label, fill markers, order lines.
3. Ticket: all order types above (as far as each vault mode allows: public vaults go through the contract's checks;
   API vaults use the key), TIF, TP/SL on entry, size unit switch, slider with detents, Mid button, book price click.
4. Order book: grouping, unit switch, layout options; trades tab.
5. Account tabs with the same columns and filters.

## Status (2026-12-28, branch `feat/no-market-caps`, uncommitted)

Chart library: **lightweight-charts 5.3.0**, already a dependency (`web/package.json`) and already the terminal's
chart (`components/PriceChart`). TradingView's Advanced Charts needs a licence and was not added. Lightweight-charts
has the crosshair with axis labels, price lines and markers; the measure tool, the right-click menu and the order /
position lines are ours, drawn over it.

| Item                                                                                                                                                                                                                                                                                                                                     | State                                                                                                                                                                                       | Where                                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Position row: Limit close dialog (position facts, price + Mid, size prefilled 100 %, slider with quarter stops + % box, unit coin / USDC, PnL estimate, Cancel / "Close n% at limit", type switch Limit / Market)                                                                                                                        | done, all modes                                                                                                                                                                             | `components/TradeTerminal/ClosePositionDialog.tsx`, `SizeSlider.tsx`, `PositionDialogs.module.scss`; maths in `components/OrderForm/orderMath.ts` `closeQuote` (tested) |
| Position row: Market close opens the same dialog on Market (slider at 100 %, size in coin and USD, PnL locked in, slippage note, worst price, Cancel / "Close n% at market"); confirm sends a reduce-only IOC through the terminal's order path. Close all asks once and closes each at 100 %                                            | done                                                                                                                                                                                        | `TerminalAccount.tsx`, `ClosePositionDialog.tsx`                                                                                                                        |
| Ticket: an order on the other side of a position needs no margin up to the position's size (closing frees margin); only the part past it is margined, with its fee. The slider's 100 % is the position plus the free margin's buying power; reduce-only stops at the position. "This order" line says open / add / reduce / close / flip | done                                                                                                                                                                                        | `components/OrderForm/orderMath.ts` `quoteOrder` (tested), `OrderForm.tsx`                                                                                              |
| Position row: TP/SL column ("tp / sl" from the resting trigger orders) + pencil → "TP/SL for position" dialog (TP / SL price ⇄ gain / loss in % or $, amount, limit prices, replace the resting legs)                                                                                                                                    | done for API vaults; public vaults show the column read-only with the reason (contract sends limit orders only, knowledge W2)                                                               | `TpslDialog.tsx`, `components/OrderForm/TpslFields.tsx`, handlers in `TradeTerminal.tsx` (`closePosition`, `setTpsl`)                                                   |
| Chart: crosshair labels on both axes (dashed lines)                                                                                                                                                                                                                                                                                      | done                                                                                                                                                                                        | `PriceChart.tsx` crosshair options                                                                                                                                      |
| Chart: right-click menu — Copy price, Copy time, Measure from here, Reset view; "copied" toast                                                                                                                                                                                                                                           | done                                                                                                                                                                                        | `PriceChart.tsx`                                                                                                                                                        |
| Chart: Measure tool (toolbar toggle: click start / click end; Shift+drag; Esc clears) with Δprice, Δ%, bars, duration                                                                                                                                                                                                                    | done                                                                                                                                                                                        | `PriceChart.tsx`, maths in `lib/terminal/chartMath.ts` (tested)                                                                                                         |
| Chart: entry line "PNL ±$ \| size", liquidation line, fill markers B / S / L                                                                                                                                                                                                                                                             | done (kept)                                                                                                                                                                                 | `PriceChart.tsx`                                                                                                                                                        |
| Chart: open-order lines; trigger orders at their trigger price labelled with the type                                                                                                                                                                                                                                                    | done (not draggable)                                                                                                                                                                        | `PriceChart.tsx`, `CoreOrderView.triggerPx`                                                                                                                             |
| Ticket: Market / Limit with TIF GTC / ALO / IOC, Mid, size unit coin / USD, slider with 5 stops ⇄ % box, Reduce only, book price click fills the price                                                                                                                                                                                   | done (kept; book click now re-fills the same price)                                                                                                                                         | `components/OrderForm/*`                                                                                                                                                |
| Ticket: Pro ▾ — Stop limit, Stop market, Take profit limit, Take profit market, Scale, TWAP                                                                                                                                                                                                                                              | done for API vaults (exchange API `order` with `t.trigger`, `twapOrder`); hidden on public vaults with a one-line reason                                                                    | `OrderTabs.tsx`, `OrderFields.tsx`, `OrderForm.tsx`, `lib/hooks/usePlaceOrder.ts` (`placeGroup`, `twap`, `capabilities`)                                                |
| Ticket: TP/SL on entry (checkbox on Market / Limit → TP / SL price + gain / loss) sent with the order as `normalTpsl`                                                                                                                                                                                                                    | done for API vaults                                                                                                                                                                         | `OrderForm.tsx`, `TpslFields.tsx`                                                                                                                                       |
| Ticket: $10 minimum order check (knowledge X9)                                                                                                                                                                                                                                                                                           | done                                                                                                                                                                                        | `orderMath.ts` `tooSmall`                                                                                                                                               |
| Order book: grouping, unit switch, spread row, Trades tab                                                                                                                                                                                                                                                                                | already there                                                                                                                                                                               | `components/OrderBook`                                                                                                                                                  |
| Order book: Tab / Stacked / Large layouts                                                                                                                                                                                                                                                                                                | not done (priority 4)                                                                                                                                                                       | —                                                                                                                                                                       |
| Account tabs: Balances / Positions / Open orders / Trade history                                                                                                                                                                                                                                                                         | there; Funding history, Order history, TWAP, Chase tabs and Side / Market filters not done (priority 5)                                                                                     | `TerminalAccount.tsx`                                                                                                                                                   |
| Chase, Trailing stop, Reverse                                                                                                                                                                                                                                                                                                            | not done: Hyperliquid's app runs these from the browser as loops that keep re-placing orders; nothing on the exchange API expresses them as one order, and we run nothing in the background | —                                                                                                                                                                       |
| Margin mode (Isolated)                                                                                                                                                                                                                                                                                                                   | not offered: public vaults go through the contract (cross only); the terminal keeps cross for API vaults too                                                                                | `MarginPills.tsx`                                                                                                                                                       |
| Draggable order / TP/SL lines on the chart                                                                                                                                                                                                                                                                                               | not done                                                                                                                                                                                    | —                                                                                                                                                                       |

Definitions chosen where Hyperliquid's own are not documented in `docs/knowledge`:

- TP/SL "gain %" is the move of the trigger from the entry price in percent of the entry; "$" is the PnL on the
  covered size. A long's TP sits above the entry and its SL below; a short's the other way (`orderMath.tpslPrice`).
- A triggered market order (stop market, take-profit market, TP/SL legs) is sent with a limit 5 % past its trigger
  (`TRIGGER_MARKET_SLIPPAGE`) so it still fills in a fast market; the ticket's plain market order keeps 1 %.
- Scale: rungs evenly spaced from Start to End, sizes growing linearly from the first to the last by Size skew
  (1 = even), total split to the market's lot (`orderMath.scaleOrders`).
- Position TP/SL without an amount uses `positionTpsl` (follows the position's size); with an amount `normalTpsl`
  (fixed size). Source: the SDK's `order` schema (`@nktkas/hyperliquid` 0.33.3).

Tests: `components/OrderForm/orderMath.test.ts` (trigger pricing, $10 minimum, partial-close size ⇄ %, TP/SL
gain ⇄ price round trip and sides, scale ladder, TWAP minutes), `lib/terminal/chartMath.test.ts` (measure, interval
seconds, duration formatting). `tsc`, `vitest`, `eslint`, `prettier`, `design:check` clean at this checkpoint.
