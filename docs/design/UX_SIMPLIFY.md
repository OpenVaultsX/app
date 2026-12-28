# UX simplification, 2026-12-27

Branch `feat/no-market-caps`, `web/**`. Owner's brief: "eyes run all over the place, too many buttons, unclear how much
of it is needed"; "where our vault and its settings are: package all of it nicely; walk the user path again, it must
be lighter"; "the font is small everywhere"; "the top with round things looks cringe". Decisions in force kept: API
vault = leader's trust (no tracking UI, no outside-funds warning for API vaults; HYPE gas notice, key status and
"To HyperEVM" under Advanced stay), `KeyHere` replaces every "go to Settings" hint, setup steps stay the guide for a
new vault, no backend, chain time, no timers.

## 1. Vault page `/vault/<addr>` (`components/Factsheet/*`)

| Block | Before | After |
|---|---|---|
| Leader strip | text + 3 links (Studio, API key / Settings, Open the terminal) + header Save + Share = 5 actions | text + **Manage** (studio) + **Trade** (terminal) = 2; Save and Share hidden for the leader (Share lives in the studio) |
| Chart | 4 series (PnL, Account value, Return, Share price) × 4 periods, a 4-box PnL-by-period strip, a source paragraph | 2 series (PnL, Share price) × 4 periods; strip gone; caption + source behind one "?" (`InfoTip`) by the title |
| Key figures | 7 tiles: share price, TVL, 30-day, all-time, max DD, depositors, leader stake | 4 tiles: TVL, since launch, max drawdown, depositors (+ in profit). Share price = chart series; 30-day = redundant with the chart period; stake = Terms row |
| Beside the ticket | "Protected by the contract" box (4 rows, API trust warning again, link) | one link "All contract terms" → Terms tab. API trust warning once, in the deposit panel |
| Positions tab | table + paragraph (notional, cap sentence); spot tokens table + valuation paragraph | table + one figure line, cap sentence behind "?"; spot tokens heading with "?" |
| Depositors tab | table + method paragraph | table; method behind "?" in the figure line |
| Terms tab | contract terms, platform settings + note paragraph | + "Withdrawals go to: your wallet only", + "Leader's own money"; platform note behind "?" |

Buttons/toggles on the page for a leader: before 5 (strip, header) + 8 (chart) + 5 tabs + ticket; after 2 + 6 + 5 + ticket.

### The stake bug

"Leader stake" (vault page) and "Your stake" (studio) showed "—" although the leader held every share. Cause: the
stake came only from the vault's event log (`useVaultHistory.ts` `readHistory`), which asks `eth_getLogs` for the
factory's `VaultCreated` from the deployment's start block and for the vault's own logs from creation to now, in one
call each. The public HyperEVM RPC refuses `eth_getLogs` over more than 1000 blocks (`docs/knowledge/hyperliquid-facts.md`
E1), so for any vault older than about 17 minutes the whole history read throws, react-query retries the same call, and
every log-derived figure (stake, depositors, flows) stays "—". Fix: `useVaultList` already read `balanceOf(leader)`
for the deposit cap; it is now part of `VaultSummary` (`leaderShares`) and `adapters/ours.ts` takes the stake from it
first, the log second, null only without either. Test: `lib/vaults/adapters/ours.test.ts` "takes the leader's stake
from the contract read, with or without the event log". The other log-derived figures are a known gap (APP_MAP gap 18).

## 2. Studio `/vault/<addr>/studio` (`components/Studio/*`)

| | Before | After |
|---|---|---|
| Sections | 5 tabs: Overview, Share & grow, Depositors, Settings, Trading | 3: **Overview**, **Trading**, **Settings**. `?tab=share` and `?tab=depositors` redirect (`tabs.ts` `resolveStudioTab`, tested) |
| Header actions | Public page, Open terminal, Share (3 buttons) | Trade, Share (2); "Public page" is a text link under the name and the vault's name in the top bar |
| Overview, new vault | 5 "—" tiles, chart "no size history", empty activity, fee card, stake card, results card | one card "No deposits yet" with the seed, the stake share and the link to the page; setup steps above it until done |
| Overview, with depositors | 5 tiles + 5 cards (size, activity, fee earned, your stake, depositors' results) + period toggle row | 5 tiles (fee note behind "?") + size-and-flows (period toggle in its header) + activity + depositors table (in profit, median in the header). Fee / stake / results cards gone: their figures were already in the tiles |
| Depositors tab | table + monthly cohorts | table inside Overview; cohorts removed (`lib/vaults/studio.ts` `cohorts` deleted with its test) |
| Share & grow tab | share card, options card, profile card, links card (6 buttons) | **Share dialog**: card preview, options, copy link, copy showcase link, edit showcase (3 buttons) |
| Settings | 2-column grid: fixed terms, "What can change", builder, stop, API key panel, leader panel | one ordered list: 1 API key (with `KeyHere` when the key is not in this browser, referral), 2 vault money (Advanced: moves, gas), 3 builder fee, 4 profile on cards, 5 fixed terms (read-only, "why" behind "?"), 6 stop. "What can change" card removed; its one fact (your stake moves like anyone's) is in the terms note |
| API key panel | "No key in this browser" warning + Create key button | `KeyHere` in place (paste or new key); Replace key only when the key is here |

## 3. Paths

### Leader: create → setup → first trade → share → manage → withdraw/stop

| Step | Screens, clicks | Before | After |
|---|---|---|---|
| Create | `/create` form, 1 submit | setup steps on the form | same |
| Setup | vault page or studio, steps strip | strip on the page + studio, sidebar note | same strip, now the only thing above the Overview's "No deposits yet" card; disappears when done |
| First trade | strip → terminal | 3 strip links, terminal under a different global header | **Trade** in the strip or studio; terminal in the same app shell |
| Share | studio → Share & grow tab (4 cards) | 2 clicks, 6 buttons | **Share** button → dialog, copy link |
| Manage | studio: 5 tabs + 3 header buttons | | 3 tabs + 2 buttons; Settings is one ordered list |
| Withdraw own stake | vault page ticket | | same ticket; "Add to your stake" card gone (the ticket does it) |
| Stop | Settings → stop card → typed confirmation | | same, last item of the list |

### Depositor: Discover → vault page → deposit → portfolio → withdraw

| Step | Before | After |
|---|---|---|
| Discover | sidebar with platform stats block and Test cases | sidebar: Discover, Portfolio, Your vaults, Saved; About / How it works / Docs / legal at the foot |
| Vault page | 7 tiles, 2 chart toggles rows + strip, protect box, API warning twice, 3 paragraphs | 4 tiles, 2 toggle rows, API warning once, "?" tips; "All contract terms" link |
| Deposit | ticket | same (gas notice in the withdraw flow kept) |
| Portfolio | — | unchanged |
| Withdraw | ticket | unchanged |

Kept and why: the four chart periods (the owner asked to keep toggles); the Terms tab in full (depositors read it);
the setup steps (owner); the HYPE gas notice; key status and expiry; "To HyperEVM" under Advanced; the Positions /
Activity / Depositors / Terms / Leader tabs (each is data, none duplicates another).

## 4. Navigation and frame

- Side menu: platform stats block and "Test cases" removed; the foot has About, How it works, Docs, Terms, Risks. Test
  cases link added to the landing footer (`Landing.footer.testCases`); the page itself stays.
- Phone bottom bar: Discover, Portfolio, Your vaults (Test cases dropped).
- The old global header (pill nav, network chip, Add funds, Create vault, GitHub circle) and the old footer are deleted
  (`components/Header`, `components/Footer`). Every page but the landing and a vault's showcase is in the app shell:
  terminal, how it works, docs, constants, admin, terms, risks (`AppShell` `prerendered` for server-rendered text,
  `wide` for the terminal). The landing keeps its own bar, untouched.
- Terminal: `TradeRoute` renders inside `AppShell wide`; the terminal lost its negative margins and now fills the
  surface under the 56 px top bar (`height: calc(100vh - 56px - 8px)`). Its layout is unchanged otherwise.
- `isAppShellPath` is gone (nothing decides between frames any more); `App.terminal` names the terminal in the top bar.

## 5. Type scale

`styles/variables.scss`, one step up for the app: 2XS 12, XS 13, S 14, M 16, ML 18, L 22, XL 30, 2XL 36, Hero 46
(was 11 / 12 / 13 / 15 / 17 / 20 / 28 / 34 / 44). Nothing under 12. The terminal keeps its density on its own tokens
`$denseXS` 12, `$denseS` 13, `$denseM` 15, used by TradeTerminal, PositionDialogs, OrderForm, LeverageDialog,
OrderBook, PriceChart, MarketSelector, TraderKeyBar, MoreMarkets (their `$textSize2XS/XS/S/M` were replaced; `L`
stays shared). Checked by reading the CSS: fixed heights that hold text are 22 px (Badge, XS), 24–28 px (segmented
buttons, XS), 30 px (small Button, Tabs, S), 40 px (Button, Input), 42 px (page tabs): all fit the new sizes. The
sidebar is 248 px with ellipsis on names; the top bar hides the parent crumb and ellipsizes the title under 900 px;
tables sit in `overflow-x: auto` wrappers; the key-figure strip is 2 columns under 900 px with `nowrap` figures of at
most 9 characters at 22 px. No horizontal page scroll at 375 px follows from this.

## 6. Design system

| Component | Change |
|---|---|
| `styles/variables.scss` | new tokens: `$textOnFill` (text on a filled button or badge), `$shadowFloat` (the one shadow for menus, tooltips, pickers), `$denseXS/S/M` (terminal) |
| `styles/mixins.scss` | `segmented` mixin: the one segmented switch |
| Factsheet `.seg`, Studio `.seg`, Discover `.seg/.fseg` | three hand-drawn segmented switches → `@include mixins.segmented` |
| ConnectButton menu, InfoTip, SourceLink, MarketSelector picker, PriceChart menu, OrderForm picker, ModePill | seven different shadows → `$shadowFloat` |
| Button, Confirm, OrderForm, PositionDialogs, EmergencyPanel, FundWallet | `color: #fff` → `$textOnFill` |
| TradeTerminal favourites star | `#f5c542` → `$warning` |
| Header (deleted) | pill nav, pill chips, GitHub circle, 60 px bar with blur: the only place with its own 999 px radii and glass; gone with the component |
| FundWallet | `header` variant and `Funding.openShort` removed (only the old header used them). Relay's purple stays: a third-party brand, not a theme colour |
| Factsheet | `.protect`, `.trust`, `.pnlStrip`, `.cnote`, `.stripLink` styles removed; key strip 7 → 4 columns |
| Studio | `.coh`, `.na`, `.stack`, `.c5`, `.c7` removed; `.settings` ordered list, `.stepNum`, `.fresh`, share dialog styles added |
| AppShell | `.pulse`, `.pulseHead` removed; `.content.wide` for the terminal; `how` pixel glyph replaces `tests` |

Remaining 50 % radii are circles by design (dots, spinner, avatar, the "?" trigger, the faucet mark); 999 px radii
remain only on the landing, the showcase, the vault art and the slider thumbs. The terminal's panels (order form,
book, account tabs, dialogs) already used the shared colour and radius tokens; only their type and shadow tokens
changed. Not unified in this pass: the empty / loading / error blocks (`Factsheet .empty`, `Studio .empty`,
terminal `empty.*` strings) are three similar blocks with the same tokens; a shared `ui/Empty` is the next step.

## Checks

`npx tsc --noEmit -p .`, `npx vitest run` (48 files, 332 tests), `npx eslint .`, `npx prettier --check .`,
`npm run -s design:check`, anti-slop on `i18n/messages.json` (18 pre-existing "leverage" tells, none added): clean.
