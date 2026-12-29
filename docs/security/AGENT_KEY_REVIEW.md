# Agent (API) key handling: adversarial review

Scope: how OpenVaults creates, stores, uses, shows and replaces a vault's Hyperliquid API key (Agent mode) and the
strict-mode trading key. Branch `feat/no-market-caps` at `224cbc8`, read-only; every statement below points at the
code that backs it. Hyperliquid behaviour is taken from `docs/knowledge/hyperliquid-facts.md` (row ids in brackets),
not from memory.

Status (2026-12-28): the findings below were worked through on the same branch; the table carries a Status column and
the section "Fixes" at the end says what changed, file by file, and what stays open. Line numbers in the body refer to
`224cbc8`, before the fixes.

## The owner's question: "Can anyone read our API key that we get through the contract? Is it 100% impossible?"

Short answer: nobody can get the key **from the contract, the chain or Hyperliquid**, and that part is guaranteed by
construction. The key can only be read by **code running in the leader's browser on the site's origin, or by someone
with the leader's device**. Whether that happens is not a property of the contract; it depends on the site's build
being clean and the browser being clean. So: not 100%, and no browser-held key ever is. What follows is where the
line sits today.

Guaranteed by construction (verified in code):

- The key is 32 random bytes from the browser's CSPRNG (`generatePrivateKey` -> noble `randomPrivateKey` ->
  `crypto.getRandomValues`), made in the page and never derived from anything a server knows.
- Only the **address** goes anywhere: `setAgent(address)`, the `AgentSet(address)` and `Activated(builder, agent)`
  events, and the CoreWriter payload `abi.encode(wallet, name)` (action 9). No contract field, event, calldata or
  Hyperliquid action carries the key or anything derivable from it.
- Signatures cannot leak it: viem signs with RFC 6979 deterministic ECDSA (low-s), so the "nonce reuse" attack on
  ECDSA is impossible by construction. The Hyperliquid action nonce is a timestamp and has nothing to do with the
  signing nonce.
- The key is sent to no server. It is used only inside the Hyperliquid SDK's `ExchangeClient`, which signs actions
  and posts the **signature** to `api.hyperliquid.xyz`. There is no backend of ours, no analytics, no error
  reporting, no WalletConnect relay, no console logging, no URL parameter, no `postMessage` with it.
- Nobody else can add a second API wallet to the vault's account: the account is the contract, `approveAgent` needs
  the account's own signature, which does not exist. The one key registered through `setAgent` is the whole surface.

Depends on the integrity of the site and the browser (the real risk):

- The key sits in **plaintext `localStorage`** (`openvaults:agent:<chainId>:<vault>`). Any JavaScript that runs on the same
  origin reads it in one line. Today that origin's JavaScript is: our own bundle, and the 18 runtime npm packages
  compiled into it. There is **no Content-Security-Policy** or any other security header on either deployment, so a
  single XSS or a compromised dependency has no second barrier and can exfiltrate to any host.
- On GitHub Pages the origin is `openvaultsx.github.io`, which is **shared by every Pages site of the organisation**.
  Any other repository in the org with Pages enabled runs on the same origin and can read the key. Today Pages runs
  the demo chain only (test money), so this is a loaded gun rather than a live loss.
- Anyone who can change the JavaScript served can take every key the moment a leader opens the site: GitHub org
  members who can push to `main` (Pages workflow deploys on push), whoever can `git push demo master` or has root on
  the server (the post-receive hook rebuilds and restarts the site), and the Cloudflare account in front of the
  server (TLS terminates there).
- On the device: browser extensions with page access, React DevTools, the password manager if it offers to save the
  pasted key, anyone with the unlocked computer. "Export key" renders the private key in the DOM with no
  re-authentication and no auto-hide.

Weak today, fixable: no CSP/security headers; plaintext storage with no optional passphrase; the shared Pages origin;
the paste field is a `password` input that browsers may offer to store and sync; no `X-Content-Type-Options` and no
`frame-ancestors`; GitHub Actions pinned to mutable tags; `rehype-raw` (raw HTML in Markdown) in the dependency set.

---

## 1. On-chain and signature surface

| Claim                                             | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Key generated in the browser with a CSPRNG        | `web/lib/hyperliquid/agentKey.ts:14-17` calls viem `generatePrivateKey()`; `web/node_modules/viem/_esm/accounts/generatePrivateKey.js:8-10` returns `secp256k1.utils.randomPrivateKey()`; `@noble/curves/esm/abstract/weierstrass.js:835-837` maps `CURVE.randomBytes(length)` to a field element; `@noble/curves/esm/secp256k1.js:15` imports `randomBytes` from `@noble/hashes/utils`, documented at `utils.js:857` as "Cryptographically secure PRNG backed by `crypto.getRandomValues`" and throwing if the runtime has none (`utils.js:865`). |
| Only the address reaches the chain                | `contracts/src/OpenVaultOps.sol:73-76` `setAgent(address newAgent)`; `contracts/src/OpenVaultBase.sol:612-617` `_registerAgent` stores `agent`, calls `CoreWriterLib.addApiWallet(newAgent, AGENT_NAME)`, emits `AgentSet(newAgent)`; `contracts/src/OpenVault.sol:86` stores `params.initialAgent` at creation; `OpenVaultBase.sol:385-386` registers it at activation and emits `Activated(builder, agent)`. Event signatures: `contracts/src/interfaces/IOpenVault.sol:10,41,43`.                                                               |
| CoreWriter payload is address + name              | `contracts/lib/hyper-evm-lib/src/CoreWriterLib.sol:205-209`: `abi.encodePacked(uint8(1), ADD_API_WALLET_ACTION, abi.encode(wallet, name))`, name is the constant `"leader"` (`OpenVaultBase.sol:49`). Matches [X14]: action 9 carries only address and name.                                                                                                                                                                                                                                                                                       |
| Trader key (strict mode): address only            | `contracts/src/OpenVaultOps.sol:80-93` `setTrader(address, uint64)` stores `trader`/`traderExpiry`, emits `TraderSet`, forwards `msg.value` HYPE to the trader address.                                                                                                                                                                                                                                                                                                                                                                            |
| Signing is deterministic, low-s                   | `web/node_modules/viem/_esm/accounts/utils/sign.js:25-29` calls `secp256k1.sign(hash, privateKey, { lowS: true, extraEntropy })`; noble `weierstrass.js:929-951` implements RFC 6979 (optional extra entropy only adds randomness, never removes determinism). No two signatures can share a `k` for different messages, so the private key cannot be recovered from any number of observed signatures.                                                                                                                                            |
| Hyperliquid action nonce is unrelated to ECDSA    | `@nktkas/hyperliquid/esm/signing/_l1.js:25-38` hashes `action                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |     | nonce |     | vaultMarker |     | expiresMarker`and signs the result with`signTypedData` (`_abstractWallet.js:167-172`); the nonce is a millisecond timestamp used by Hyperliquid for replay protection, not a signing nonce. |
| Revocation address is public-derived, never a key | `OpenVaultBase.sol:804-815` `_revokeAgent` registers `keccak256(vault, "revoked", revocations, blockhash)` as the agent: an address nobody has a key for. Fine.                                                                                                                                                                                                                                                                                                                                                                                    |

Verdict: nothing on chain, in calldata, in events, in CoreWriter payloads or in signed Hyperliquid actions contains the
private key or lets anyone compute it. This is the part of the owner's question that is "100%".

## 2. Network surface

| Check                                    | Result                                                                                                                                                                                                                                                                                                                                                                                                                                        | Evidence                                                                                                                        |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Our own server receives the key          | No. The only API routes are the link pictures, `web/app/og/[file]/route.ts` and `web/app/og/site.png/route.ts`: they take nothing but a vault address, read public data (the chain and the indexer) and never see a key. All key code is `'use client'` and `localStorage` reads are in try/catch so SSR never touches it.                                                                                                                                                                                                                                                      |
| Hyperliquid receives the key             | No, only signatures and the public address. Call sites: orders `web/lib/hooks/usePlaceOrder.ts:222,259,278`, cancels `web/components/TradeTerminal/TradeTerminal.tsx:254`, dex moves `web/components/TradeTerminal/DexMargin.tsx:94`, referral `web/lib/hyperliquid/referral.ts:23-30`. All go through `ExchangeClient` with `HttpTransport({ isTestnet })` (default Hyperliquid API hosts).                                                  | `web/lib/hooks/useAgentExchange.ts:25-34`.                                                                                      |
| Other third-party requests               | Hyperliquid info/WS API (`web/lib/hyperliquid/clients.ts:10,16`), `stats-data.hyperliquid.xyz` GET (`web/lib/hooks/useHyperliquidVaults.ts:8`), the chain RPC through wagmi `http()` (`web/lib/config/wagmi.ts:20-24`), optional read-only indexer GET (`web/lib/vaults/indexer.ts:11`), pictures of markets from `app.hyperliquid.xyz` (`web/ui/CoinIcon/CoinIcon.tsx`, an `<img>` without a referrer). None take a body built from the key. | grep `fetch(` across `web/lib`, `web/components`, `web/app`: one hit.                                                           |
| Analytics, error reporting, Sentry, gtag | None in `web/package.json` dependencies (18 runtime packages, listed below) and no matching import.                                                                                                                                                                                                                                                                                                                                           | `web/package.json:21-39`.                                                                                                       |
| WalletConnect / relays                   | None: `connectors: []`, wallets found via EIP-6963 announcements only.                                                                                                                                                                                                                                                                                                                                                                        | `web/lib/config/wagmi.ts:17`.                                                                                                   |
| Console logging                          | None in `web/` outside tests (grep `console.(log                                                                                                                                                                                                                                                                                                                                                                                              | error                                                                                                                           | warn | debug | info)` returns nothing). | —   |
| URL parameters, hash, history            | The key is never placed in a URL. `?a=` and `?tab=` are read and validated (`isAddress`, `resolveStudioTab`).                                                                                                                                                                                                                                                                                                                                 | `web/components/RouteAddress/RouteAddress.tsx:27-41,77-78`.                                                                     |
| `postMessage`                            | Only inside the art worker pool, with `{id, address, monthReturn}`; no key.                                                                                                                                                                                                                                                                                                                                                                   | `web/lib/art/inkSheets.ts:50`, `web/lib/art/inkSheet.worker.ts:19`.                                                             |
| Google Fonts at runtime                  | Not in the browser: `next/font/google` downloads at build time and serves the font files from our origin. The server fetches `fonts.googleapis.com` in `web/app/og/draw.tsx` only to draw a vault's link picture when its name has letters the bundled faces lack (non-Latin scripts), with a 3 s limit and a minute's pause after a failure; no key is near it.                                                                                                                                                                                                                |
| Devnet path                              | `useLocalAgentOrder` signs a digest with the key and sends the **signature** in a transaction from anvil's unlocked relayer; devnet only.                                                                                                                                                                                                                                                                                                     | `web/lib/hooks/useLocalAgentOrder.ts:58-70`.                                                                                    |

Verdict: the key leaves the browser only as ECDSA signatures over Hyperliquid actions. No network leak path exists in
the current code.

## 3. Browser surface

### 3.1 Where the key lives in the page

- `localStorage["openvaults:agent:<chainId>:<vault>"]` as plain hex, written by `saveAgentKey`, read by
  `loadAgentKey` (`web/lib/hyperliquid/agentKey.ts`). The trader key is in `openvaults:trader:<chainId>:<vault>`
  (`web/lib/hooks/useTraderKey.ts`). Every name the site keeps is made by `storageKey` in `web/lib/storage/keys.ts`:
  one prefix, the kind, the base path as a namespace on a shared origin (F1), then the parts; what was kept under the
  older names (`hypervaults:…`, and `hypervaults:agent:<vault>` before chain scoping, F9) is moved on the first read.
- React state and props: `useAgentExchange` keeps `{privateKey, address}` in state (`useAgentExchange.ts:16`),
  `TradeTerminal` passes `agentKey` down (`TradeTerminal.tsx:78,85,396`), `OrderForm` takes it as a prop
  (`web/components/OrderForm/OrderForm.tsx:52,66`), `ApiKeyPanel` holds it (`ApiKeyPanel.tsx:37`). The trader key is
  also in the React Query cache under `['trader-key', chainId, vault]` (`useTraderKey.ts:43-49,92`). All readable from
  React DevTools or any extension with page access.
- `localStorage["openvaults:made:<chainId>:<the key's own address>"]` as `{"key": <hex>, "at": <ms>}`: a key made
  here, from before the wallet is asked to register it (a creation, "New key here", a replacement) until a vault that
  has registered its address takes it (`keepMadeKey` and `claimAgentKey`), or `sweepMadeKeys` lets go of it (F8).
- The DOM, when revealed: `<code>{agentKey.privateKey}</code>` and a `<pre>` JSON block with the key
  (`ApiKeyPanel.tsx:116,119-123`). No auto-hide, no re-authentication, revealed state persists until toggled or the
  component unmounts (`ApiKeyPanel.tsx:38,106,130`).
- Panel gating is UI-only: the Studio renders `ApiKeyPanel` only when the connected wallet is the leader
  (`web/components/Studio/Studio.tsx:69-71`), but the key is in storage regardless of which wallet is connected.

### 3.2 XSS sinks

| Sink                                                                                       | Finding                                                                                                                                                                                                                                                                                                                                                                                              | Evidence                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dangerouslySetInnerHTML`, `innerHTML`, `document.write`, `eval`, `new Function`, `srcdoc` | None in `web/` source.                                                                                                                                                                                                                                                                                                                                                                               | grep returns nothing.                                                                                                                                                                                                                                                      |
| Markdown with raw HTML (`react-markdown` + `rehype-raw`)                                   | Present, in `DocsArticle` only. Input is the repo's GitBook Markdown read with `fs.readFileSync` at build time, not on-chain or user text. Safe today; one future call with profile text would be a complete XSS and the key would be gone.                                                                                                                                                          | `web/components/Docs/DocsArticle.tsx:3-5,76-82`; source `web/lib/docs/book.ts:25,58`.                                                                                                                                                                                      |
| On-chain profile text (leader-controlled: name, headline, pitch, links, avatar)            | Rendered as React children (auto-escaped) and split on blank lines, never as HTML. Links: contract requires `https://` (or `ipfs://` for the avatar) and bans control characters and spaces; the site renders `href={profile[key]}` with `rel="noopener noreferrer nofollow ugc"`. Avatar: `https://` only, `referrerPolicy="no-referrer"`. `javascript:` URLs are impossible by the contract check. | `contracts/src/VaultProfiles.sol:114-127,159-166`; `web/components/VaultShowcase/ShowcaseView.tsx:69-73,129-137,150,162-181`; `web/lib/types/profile.ts:88,98-100`; `web/components/Discover/VaultCard.tsx:192-193`; `web/components/Factsheet/FactsheetTabs.tsx:427,432`. |
| i18n                                                                                       | `t()` returns strings rendered as text; `t.raw()` returns arrays mapped to text nodes; no `t.rich` with HTML.                                                                                                                                                                                                                                                                                        | e.g. `ApiKeyPanel.tsx:146`, `web/app/[locale]/how-it-works/page.tsx:108,122`.                                                                                                                                                                                              |
| Inline boot script                                                                         | `themeBootScript` is built from the constant `LOOK` object at module load, no user input.                                                                                                                                                                                                                                                                                                            | `web/lib/theme.ts:182-184`, `layout.tsx:120-125`.                                                                                                                                                                                                                          |
| URL params                                                                                 | `?a=` validated with `isAddress` before use; `?tab=` mapped through `resolveStudioTab`; `?v=` parsed by `parseCompare`. Static 404 redirect script matches `0x[0-9a-fA-F]{40}` only.                                                                                                                                                                                                                 | `RouteAddress.tsx:29-30,77-78`; `web/scripts/build-pages.mjs:35-38`.                                                                                                                                                                                                       |
| `target="_blank"`                                                                          | Every external anchor has `rel="noreferrer"` (implies `noopener`) or the full `noopener noreferrer`.                                                                                                                                                                                                                                                                                                 | `DocsArticle.tsx:52-53`, `SourceLink.tsx:49-51`, `ShowcaseView.tsx:175-176,271-272,281-282`, others listed in the grep.                                                                                                                                                    |
| iframes, service workers                                                                   | None (`public/` contains only `brand/`; no `serviceWorker` reference).                                                                                                                                                                                                                                                                                                                               | —                                                                                                                                                                                                                                                                          |
| Clipboard                                                                                  | No copy button for the key; the user selects text manually. Clipboard writes exist only for addresses and share links.                                                                                                                                                                                                                                                                               | `ConnectButton.tsx:232`, `Factsheet.tsx:104`, `ShareDialog.tsx:53`, `PriceChart.tsx:372`.                                                                                                                                                                                  |
| Paste field                                                                                | `<input type="password" autoComplete="off" spellCheck={false}>`, no `<form>`, value cleared after use, checked against the registered address before saving. Browsers may still offer to **save a password-type field in the password manager** (Chrome ignores `autocomplete="off"` for password fields), which would copy the key into a synced credential store.                                  | `web/components/KeyHere/KeyHere.tsx:58-68,34-43`.                                                                                                                                                                                                                          |

### 3.3 Headers

- `web/next.config.ts` defines no `headers()`: no CSP, no `X-Frame-Options`/`frame-ancestors`, no
  `X-Content-Type-Options`, no `Referrer-Policy`, no `Permissions-Policy`, no HSTS.
- `deploy/nginx/site.https.conf.template:41` adds only `X-Robots-Tag`. `deploy/setup.sh` adds nothing.
- GitHub Pages cannot set response headers at all; a `<meta http-equiv="Content-Security-Policy">` is the only option
  there (and it cannot carry `frame-ancestors`).

Consequence: an XSS anywhere on the origin, or a compromised bundle, can read `localStorage` and `fetch()` it to any
host with nothing in the way. Framing is allowed, so a clickjacking page can overlay "Replace key"/"Register new key"
(each still needs a wallet confirmation, so the practical gain is a denial of service to a running bot rather than
theft).

## 4. Supply chain and hosting

Runtime dependencies (`web/package.json:21-39`, exact versions, lockfile present): `@hookform/resolvers`,
`@nktkas/hyperliquid` (deps: `@nktkas/rews`, `@noble/hashes`, `decimal.js`, `valibot`), `@tanstack/react-query`,
`clsx`, `github-slugger`, `lightweight-charts`, `next`, `next-intl`, `react`, `react-dom`, `react-hook-form`,
`react-markdown`, `rehype-raw`, `remark-gfm`, `sass`, `viem`, `wagmi`, `zod`. No wallet SDK, analytics or tracking
package. Any of these, or their transitive tree, compiled into the bundle can read storage; that is inherent to a
browser app and is why the CSP matters.

Who can change the JavaScript the leader runs:

- **GitHub Pages**: `.github/workflows/pages.yml:7-10,42-60` builds `web/out` on every push to `main` and deploys it.
  Everyone who can push to `main` (or approve a merge) ships code to every leader. Actions are pinned to tags
  (`actions/checkout@v4`, `actions/setup-node@v4`, `actions/upload-pages-artifact@v3`, `actions/deploy-pages@v4`),
  which are mutable; SHA pins would close that.
- **Server**: `deploy/hooks/post-receive:11-36` rebuilds and restarts the `web` container on any push of `master` to
  the server's repo; `deploy/web-start.sh:12-15` runs `npm ci` from the lockfile and `next build` on the server. Root
  on the box, or the `demo` remote's SSH key, equals code execution in every leader's browser. Cloudflare sits in
  front ("set SSL/TLS to Full (strict)", `deploy/README.md:19`), so the Cloudflare account can also rewrite responses.
- **Subresource integrity**: not applicable in a useful way; Next's chunks are same-origin and built per deploy. The
  real control is who can deploy.

## 5. Other origins on the same site

- **Indexer** (its own repository): answers JSON only, with CORS limited to the site's origin and read methods only.
  Served from the site's origin, a future bug that returned HTML would run with access to the key; it stays on an
  origin of its own, JSON-only, with `X-Content-Type-Options: nosniff`.
  If it is instead hosted at `indexer.openvaults.io`, storage is per-origin and nothing is shared. Reading the
  indexer never involves the key either way.
- **GitHub Pages shared origin**: the site lives at `https://openvaultsx.github.io/app/` (`README.md:11`,
  `pages.yml:44`). `localStorage` is keyed by scheme+host+port, not path, so every other Pages site under
  `openvaultsx.github.io/<repo>/` (any repo in the org with Pages enabled, now or later) reads
  `openvaults:agent:*`. Today Pages targets the demo chain (`README.md:15`), but `PAGES_NETWORK` accepts `mainnet`
  (`pages.yml:5`). Never serve mainnet from this origin; put Pages on a custom domain or stop using it for the app.
- **Demo `/rpc`** is proxied on the same origin (`site.https.conf.template:46-55`); JSON only, no risk to storage.

## 6. Device and user

- Shared or unlocked computer: `localStorage` is readable from DevTools in one line; "Export key" needs no
  confirmation. Private/incognito windows lose the key when closed (the site handles `localStorage` throwing).
- Browser extensions with "read and change data on all sites" can read storage on this origin. Nothing in the site
  can prevent that; only a hardware-isolated signer could.
- Password managers: see 3.2 (the paste field is `type="password"`).
- Exporting to a bot copies the key onto the bot's host; that host's compromise has the same consequences as the
  browser's. Because the contract registers one API wallet under one name (`AGENT_NAME = "leader"`,
  `OpenVaultBase.sol:49`), the browser and the bot share the same key; "Replace key" kills the bot
  (`messages.json` `LeaderPanel.confirm.rotateKey.points`).
- Copying the key out of the `<pre>` block passes through the OS clipboard and any clipboard history tool.

## 7. Impact if the API key is stolen (knowledge rows)

Can (the attacker acts as the vault's account on Hyperliquid):

- Trade any market at any price, modify, cancel, TWAP, change leverage and isolated margin [A3]; self-dealing against
  the attacker's own account on a thin market moves depositor money out at the fill, and the contract does not see
  Agent-mode orders (`gitbook/leaders/trading-modes.md:25-28`).
- `agentSendAsset`: move USDC between the account's perp dexes, spot and its **own sub-accounts** (live-tested) [A4].
- `vaultTransfer` into any Hyperliquid vault, including one the attacker leads [A7, A9]; `borrowLend` including
  **borrow** [A8]; stake HYPE (`cDeposit2`, not delegate) [A5]; switch account mode (`agentSetAbstraction`) [A6];
  create sub-accounts [A9]; set the referrer (the site itself does this with the key, `referral.ts:30`).
- Act for sub-accounts and vaults the account leads [A11].

Cannot [A2]: withdraw to L1/EVM (`withdraw3`), send to another address (`usdSend`, `spotSend`, `sendAsset`),
`usdClassTransfer`, delegate/undelegate, unstake, approve agents or builder fees, convert to multi-sig. There is no
scoped permission on Hyperliquid [X14].

Money moved within the account is recoverable by anyone through `recover(kind, args)`
(`contracts/src/libraries/CoreRecovery.sol:10-33`; `docs/SECURITY_REVIEW.md:55-72`): untracked vault, staking,
lending, HIP-3 dex balance, sub-account (also per dex), account mode. Money lost to bad fills is not recoverable.

Expiry: Hyperliquid caps an API wallet at 180 days [X14]. The site reads `extraAgents.validUntil` once a minute and
shows live/expiring/expired/missing states (`ApiKeyPanel.tsx:45-52,87-100`, `web/lib/vaults/leader.ts:67-79`), and
registers the key with no explicit `valid_until` (CoreWriter action 9 has no such field).

Revoke or replace:

- Agent mode, normal operation: `setAgent(newAddress)` by the leader, one transaction, `whenActivated notEmergency`
  (`OpenVaultOps.sol:73-76`). The site offers it as "Replace key" (`ApiKeyPanel.tsx:62-69,143-163`) and "New key
  here" (`KeyHere.tsx:45-51`); both generate a fresh key first and save it only after the receipt. A used address
  can never be registered again (`usedAgent`, `OpenVaultBase.sol:613`). The UI states "The old key stops working at
  once"; this relies on Hyperliquid replacing the API wallet that carries the same name. The knowledge file has no row
  for that replacement rule (A12/A13 cover powers and the no-op case) — add one with a source before relying on the
  wording (`feedback_verified_facts`).
- Agent mode, emergency: `triggerEmergency` by the leader (`contracts/src/OpenVaultStop.sol:105-116`) calls
  `_revokeAgent` (`OpenVaultBase.sol:796,804-815`); anyone can resend `revokeAgent()` during a stop
  (`OpenVaultStop.sol:314-318`). There is no "revoke only, keep trading" path besides replacing the key, which is the
  right call anyway.
- Strict mode: `setTrader(0, 0)` revokes (`OpenVaultOps.sol:80-89`), exposed as "Disable"
  (`useTraderKey.ts:97-102`, `web/components/TraderKeyBar/TraderKeyBar.tsx:81`). A stolen trader key can only call
  `placeOrder`/`cancelOrder`/`moveDexUsdc` within the contract's rules until `traderExpiry`
  (`OpenVaultBase.sol:344-345`) and spend the HYPE it holds (0.02 HYPE per top-up).

Overall: the site makes replacement easy (one click plus one wallet confirmation, from three places), but it offers no
"this key may be compromised" guidance and no periodic rotation reminder beyond expiry.

---

## Findings

| #   | Severity                            | Finding                                                                                                                                                                                                                                                                                                                                                                                              | Fix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Status                                                                                                            |
| --- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| F1  | **High** (latent; demo chain today) | GitHub Pages serves the app from the org-wide origin `openvaultsx.github.io`; `localStorage` is shared with every other Pages site of the org, so any other repo's page (or a compromised member account enabling Pages on any repo) reads `hypervaults:agent:*`. `pages.yml:5` allows `PAGES_NETWORK=mainnet`.                                                                                      | Never run mainnet or testnet from this origin. Serve the app from a custom domain (or remove Pages for the app and keep it docs-only); refuse `mainnet` in the Pages workflow's variable check (`pages.yml:35-41`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | **fixed** (guard + namespacing; the origin itself stays shared)                                                   |
| F2  | **High**                            | No Content-Security-Policy or other security headers on either deployment (`web/next.config.ts` has no `headers()`; `deploy/nginx/site.https.conf.template:41` sets only `X-Robots-Tag`). A single XSS or compromised dependency reads the key and exfiltrates it with no second barrier; framing is allowed.                                                                                        | Add `headers()` in `next.config.ts` (and the same `add_header` lines in nginx for the proxied site): `Content-Security-Policy` with `default-src 'self'; script-src 'self' 'nonce-…' (or the hashes Next needs); connect-src 'self' https://api.hyperliquid.xyz https://api.hyperliquid-testnet.xyz wss://api.hyperliquid.xyz wss://api.hyperliquid-testnet.xyz https://rpc.hyperliquid.xyz https://rpc.hyperliquid-testnet.xyz https://stats-data.hyperliquid.xyz <indexer>; img-src 'self' https: data:; frame-ancestors 'none'; object-src 'none'; base-uri 'self'`, plus `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, HSTS. For the static export use a `<meta http-equiv>` CSP in the layout (no `frame-ancestors` possible there). | **fixed** (nonce CSP on the server, hashed `<meta>` on Pages, headers in Next and nginx)                          |
| F3  | **Medium**                          | The key is stored as plaintext and, once revealed, rendered in the DOM indefinitely with no re-authentication (`ApiKeyPanel.tsx:106-133`); it is also held in React state/props across the terminal (`useAgentExchange.ts:16`, `TradeTerminal.tsx:78,396`, `OrderForm.tsx:52`) and the trader key in the React Query cache (`useTraderKey.ts:92`). Shared computers, DevTools and extensions see it. | Offer an optional passphrase: encrypt with WebCrypto AES-GCM under a PBKDF2/Argon2 key, keep the decrypted key in memory only for the session. Auto-hide the revealed key after ~60 s and require a fresh wallet signature (or the passphrase) to reveal. Keep only the address in React state and sign through a module-level closure so the hex is not in the component tree.                                                                                                                                                                                                                                                                                                                                                                                                                          | **fixed** (confirm, 30 s auto-hide, address-only state, key read at signing; passphrase: documented as next step) |
| F4  | **Medium**                          | The paste field is `<input type="password">` (`KeyHere.tsx:59`); browsers and password managers may offer to save it as a credential, copying the key into a cloud-synced store without the leader noticing.                                                                                                                                                                                         | Use a `<textarea>` or text input with `autoComplete="off"`, `data-lpignore="true"`, `data-1p-ignore`, `data-bwignore`, `data-form-type="other"`, and mask with CSS (`-webkit-text-security: disc`) instead of `type="password"`; keep it outside any `<form>`. Tell the user not to save it in the password manager.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | **fixed**                                                                                                         |
| F5  | **Medium**                          | Deployment trust is wide and undocumented for leaders: anyone who can push `main` (Pages) or `demo master` (server hook `post-receive:11-36`), root on the server, or the Cloudflare account can ship JavaScript that reads every leader's key. Actions pinned to mutable tags (`pages.yml:28-29,48,60`; `ci.yml:15-18,30`).                                                                         | Require reviews and signed commits on `main`; restrict who holds the server SSH key; pin Actions to commit SHAs; publish the deploy trust model in `SECURITY.md` so leaders can judge how much to keep in the browser vs a bot. Consider building the static site in CI and serving it from a bucket/CDN with a release checksum shown on the site.                                                                                                                                                                                                                                                                                                                                                                                                                                                      | **open** (SHA pins need a network lookup; comments in place, see Fixes)                                           |
| F6  | **Medium**                          | `react-markdown` + `rehype-raw` (raw HTML enabled) are in the bundle (`DocsArticle.tsx:3-5,78`). Today they render only repo Markdown read at build time (`book.ts:25,58`), so there is no hole, but the same component applied to any on-chain or user text would be a complete XSS and the key is the prize. No lint rule guards `dangerouslySetInnerHTML` either.                                 | Drop `rehype-raw` unless the docs need raw HTML (GitBook hint blocks are already rewritten in `book.ts:53-58`); add `react/no-danger` and a comment on `DocsArticle` forbidding non-repo input; keep profile rendering as text (as now).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | **fixed**                                                                                                         |
| F7  | **Low**                             | The indexer is proxied on the site's own origin (`INDEXER_HOSTING.md:247-248`). It only emits JSON (`api.ts:35-36`), but a same-origin service is one content-type bug away from script execution with storage access.                                                                                                                                                                               | Serve it at `indexer.openvaults.io` (separate origin) or, if kept at `/indexer/`, add `X-Content-Type-Options: nosniff` and a CSP `default-src 'none'` at that nginx location.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | **fixed** (indexer answers; the `/indexer/` nginx location is documented, not in this branch)                     |
| F8  | **Low**                             | The key is written to storage only after the transaction receipt (`useCreateVault.ts:146`, `KeyHere.tsx:47-48`, `ApiKeyPanel.tsx:64-65`). Closing the tab between confirmation and receipt leaves a registered agent nobody holds the key for. Availability only; "New key here" recovers.                                                                                                           | Persist the candidate key under a pending slot before sending the transaction and promote it on receipt.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Done: the key is kept under `openvaults:made:…` with the creation before the wallet opens, moved to the vault that registers it, and swept once nobody waits for it (see F8 under Fixes). |
| F9  | **Low**                             | `hypervaults:agent:<vault>` is not chain-scoped, unlike the trader key (`agentKey.ts:10` vs `useTraderKey.ts:19`). The same vault address on two chains (deterministic deploys) would load the wrong key; `KeyHere` already checks the address against the registered agent, so this surfaces as "key not in this browser", not as a leak.                                                           | Include `chain.id` in the storage key (migrate the old key on first read).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | **fixed**                                                                                                         |
| F10 | **Low**                             | The UI promises "The old key stops working at once" after a replacement (`messages.json`, `LeaderPanel.confirm.rotateKey.points`). This depends on Hyperliquid replacing the same-named API wallet; the knowledge file has no sourced row for it.                                                                                                                                                    | Add a knowledge row with a documented source or a live test; soften the wording until then.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | **documented** (source found: testnet item 37; copy made conditional)                                             |
| F11 | **Low**                             | Leader-controlled avatar `<img>` loads from the leader's host (`ShowcaseView.tsx:129-137`). With `referrerPolicy="no-referrer"` no URL leaks, but the host still sees viewers' IPs. Not a key issue.                                                                                                                                                                                                 | Optional: proxy or restrict avatars to an IPFS gateway.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | **fixed** (already in place for avatars; connector icon added)                                                    |
| F12 | **Info**                            | RNG and signing are sound: CSPRNG (`crypto.getRandomValues`), RFC 6979 low-s ECDSA, action nonce is a timestamp. No nonce reuse or weak RNG path exists.                                                                                                                                                                                                                                             | None.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | info                                                                                                              |
| F13 | **Info**                            | On-chain data contains only addresses (section 1). Nothing to fix.                                                                                                                                                                                                                                                                                                                                   | None.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | info                                                                                                              |
| F14 | **Info**                            | No analytics, error reporting, WalletConnect or third-party scripts; fonts self-hosted; `target="_blank"` links carry `noreferrer`; URL params validated; no service worker.                                                                                                                                                                                                                         | None.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | info                                                                                                              |
| F15 | **Info**                            | The revealed export block lists the vault address next to the private key (`ApiKeyPanel.tsx:119-123`): convenient for `freqtrade`, but a screenshot of the panel is a complete credential.                                                                                                                                                                                                           | Add a one-line warning above the block and auto-hide (see F3).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | **fixed** (warning line + auto-hide)                                                                              |

## What to tell the owner, in one paragraph

The contract and Hyperliquid never see the key; only its address is registered, and signatures cannot be reversed
into it. That part is guaranteed. The key lives in the leader's browser in plain storage, so the real question is
"who can run JavaScript on openvaults.io or on the leader's computer": our deployers, our dependencies, any XSS we
ship, the org-wide GitHub Pages origin, extensions and whoever holds the device. Today there is no CSP, no passphrase
option and the Pages origin is shared, so the honest answer is "no server can read it, but the browser copy is only as
safe as the site build and the device". F1, F2 and F4 are cheap and should be done before any mainnet leader is asked
to keep a real key in the site; F3 decides how much key the browser should ever hold.

---

## Fixes (2026-12-28, branch `feat/no-market-caps`)

Checks run: web `tsc --noEmit`, `vitest run` (381 tests), `eslint .`, `prettier --check .`, `design:check`; a mainnet
production build (`NEXT_PUBLIC_NETWORK=mainnet next build`) started with `next start -p 3920` and read with curl;
indexer `npm test` (56 tests). The build's pages now render on demand (ƒ) instead of being prerendered: a nonce needs
a request.

### F2: Content-Security-Policy and headers

- `web/lib/security/csp.ts`: one policy builder for the server build, the static export and the tests. Hosts, per
  network: `api.hyperliquid[-testnet].xyz` (https and wss, the SDK's defaults), the chain's RPC origin
  (`rpc.hyperliquid[-testnet].xyz`, or `NEXT_PUBLIC_LOCAL_RPC_URL`'s origin on the devnet),
  `stats-data.hyperliquid.xyz`, and `NEXT_PUBLIC_INDEXER_URL`'s origin as https and wss (`lib/indexer/client.ts`
  derives its WebSocket from it). `img-src 'self' data: https:` (leaders choose avatar hosts; wallet icons are data:
  URIs from EIP-6963; the pictures of markets come from `app.hyperliquid.xyz`), `font-src 'self'` (next/font self-hosts), `style-src 'self' 'unsafe-inline'` (server-rendered
  `style=` attributes, 15 to 48 per page in the build), `worker-src 'self'` (the ink worker is a same-origin Turbopack
  chunk loaded by URL, not a blob), `frame-src 'none'`, `object-src 'none'`, `base-uri 'self'`,
  `form-action 'self'`, `frame-ancestors 'none'`. Wallets: EIP-6963 injected only, no WalletConnect, nothing to allow.
  Relay is a plain link. `csp.test.ts` pins the RPC origins to `lib/config/network.ts` and the host list per network.
- `script-src 'self' 'nonce-…'`, no `'unsafe-inline'`, no `'unsafe-eval'` (added in `next dev` only, whose runtime
  needs it). `web/proxy.ts` makes a 128-bit nonce per request, puts the policy on the request (Next reads the nonce
  from there and puts it on every inline script it renders) and on the response. `app/[locale]/layout.tsx` reads
  `headers()` so the page renders per request; a prerendered page would carry scripts without the nonce. Verified
  on `/`, `/docs`, `/vault/<address>`, `/create`: every inline script (3 to 5 per page) and every chunk `<script
src>` carries the request's nonce; no `on*=` handlers; no `eval`/`new Function` in the production chunks.
- The theme boot script is gone: `lib/look.ts` (a plain module) exports `lookAttributes`, and the layout renders the
  `data-*` attributes on `<html>` directly. Nothing of ours is inline any more; what remains inline is Next's own.
- The fixed headers are in `next.config.ts` `headers()` (`X-Content-Type-Options: nosniff`,
  `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, a minimal `Permissions-Policy`),
  on every path including `/_next/static`.
- `deploy/nginx/site.https.conf.template`: `Strict-Transport-Security` (2 years, includeSubDomains) where TLS ends,
  `nosniff` and the referrer policy for nginx's own answers (password prompt, redirects, the `/rpc` GET note). No
  second CSP in nginx: two policies are both enforced, and one without the nonce would block the page.
- Static export (`web/scripts/build-pages.mjs`): after the build, every `*.html` gets a
  `<meta http-equiv="Content-Security-Policy">` at the start of `<head>` with the sha256 of each of its inline scripts
  (the 404 redirect script included) in place of a nonce. A `<meta>` policy cannot carry `frame-ancestors`: nothing
  stops framing on GitHub Pages. `headers()` has no effect on an export, so the fixed headers do not exist there.
- Not covered by the nonce: the root `app/not-found.tsx` (requests that miss every page) stays prerendered; its inline
  scripts have no nonce and are blocked. It is one heading and a link, so nothing visible changes.
- `tsconfig.json`: `allowImportingTsExtensions` so `next.config.ts` and the build script import `csp.ts` through
  Node's own TypeScript loading.

### F1: GitHub Pages origin

- `.github/workflows/pages.yml` fails with a message when `PAGES_NETWORK=mainnet` and the `PAGES_DOMAIN` variable is
  empty: mainnet only from a custom domain. local and testnet still build on `<org>.github.io`.
- Storage keys carry the base path on a shared origin: `openvaults:agent:app:<chainId>:<vault>` when
  `NEXT_PUBLIC_BASE_PATH=/app` (`storageNamespace` in `lib/storage/keys.ts`; the trader key, the made keys, a
  wallet's creations and the create form's draft take the same namespace through `storageKey`). This
  keeps two Pages sites from reading each other's slot by name; it does not stop one from reading the other's key. The
  origin is still shared, which is why mainnet is refused there.

### F3: the key in the browser

- Components hold the key's address only. `useAgentExchange` returns `agentAddress`; the `ExchangeClient`'s wallet is
  `agentAccount(vault, address)` (viem `toAccount`), which reads the key from storage at each signature and refuses if
  the stored key is not the one for that address. `usePlaceOrder`, `OrderForm`, `TradeTerminal` take `agentAddress`;
  `useLocalAgentOrder` (devnet) and `applyReferral` read the key when they sign. The create flow keeps the key in a
  module variable until the receipt names the vault, and the form sees the address.
- `useTraderKey`: the React Query cache holds `{ address }`; `send` reads the key from storage when it signs.
- Export: a confirmation (what the key can do, no copy button, decline the password manager) before the key is read
  from storage; shown for 30 seconds or until the tab is hidden (`lib/hyperliquid/reveal.ts`, tested with fake
  timers); dropped from state when hidden, replaced or unmounted. A warning line sits above the block (F15).
- Not done: a passphrase (WebCrypto AES-GCM under PBKDF2). It needs a state model for "locked" across the terminal
  (orders must be able to fail with "unlock first"), a place to ask for the passphrase, and recovery copy; too much
  to keep small in this pass. Next step, if wanted: encrypt the stored hex, keep the decrypted key in the signer's
  closure for the session only, ask for the passphrase on the first signature and on export.

### F4: paste field

- `components/KeyHere/KeyHere.tsx`: `type="text"` masked with `-webkit-text-security: disc`, `autocomplete="off"`,
  `data-1p-ignore`, `data-lpignore="true"`, `data-bwignore`, `data-form-type="other"`, no `<form>`; the text is
  cleared on blur (the "Use key" button keeps focus in the field on mousedown so the click still lands) and on
  unmount. A note under the field says not to let a password manager keep it.

### F5: Actions pins

- Not pinned: a full commit SHA for `actions/checkout@v4`, `actions/setup-node@v4`, `actions/upload-pages-artifact@v3`,
  `actions/deploy-pages@v4` (pages.yml) and `actions/checkout@v4`, `actions/setup-node@v4`,
  `foundry-rs/foundry-toolchain@v1` (ci.yml) cannot be verified offline and nothing in the repository records one.
  The tags stay; pages.yml says so in its header. To do with network: look up each tag's commit on the release page
  and write `uses: owner/action@<sha> # vX.Y.Z`.

### F6: Markdown rendering

- `rehype-raw` removed from `package.json`/lockfile (11 packages). GitBook hints become marked blockquotes
  (`lib/docs/book.ts` `hintsToBlockquotes`: `> [!warning]` …) that `DocsArticle` renders as the same `.hint` div;
  raw HTML in Markdown now shows as text. `DocsArticle` says in its comment that only repository Markdown may be
  passed to it. ESLint `react/no-danger: error` (no existing use).

### F7: indexer answers

- The indexer (its own repository) already sent `Content-Type: application/json; charset=utf-8`, `Cache-Control`
  and `nosniff`; added to every answer including the OPTIONS preflight:
  `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'` and `Referrer-Policy: no-referrer`, with
  tests on every status code and that no body contains `<`.
- The indexer is served from an origin of its own (`deploy/nginx/indexer.conf.template`). If it is ever put on a path
  of the site's origin, add `add_header X-Content-Type-Options nosniff always;` there too.

### F8: the key before the wallet opens

- A key made for an API vault is written to `openvaults:made:<chainId>:<its address>` (with the time it was made)
  before the wallet is asked for anything: `useCreateVault` keeps it with the creation's record
  (`lib/create/pendingCreation.ts`) right before `createVault` is sent; `KeyHere` and `ApiKeyPanel` do the same before
  `setAgent`. The vault that has registered the address takes it, under its own name, from whichever page sees the
  vault first: the create page as it finds the vault on chain, the vault's own page on opening (`claimAgentKey`).
- When it is let go of: with its creation, when the wallet declines, the transaction reverts, the wallet replaces it
  with one that makes no vault, or the network has no trace of it ten minutes after it was sent (`end` and the lost
  case in `useCreateVault`); when its creation is a day old (`loadPending` drops both); and by `sweepMadeKeys`, run
  every time the create page resumes, which drops every made key older than a day and those of creations whose vault
  has a key in this browser already. A key the wallet answered with an error for stays as long as its creation does,
  because the transaction may have been sent all the same and the vault then needs it. "New key here" on a vault also
  drops the key made for the agent it replaces.
- Tests: `lib/hyperliquid/agentKey.test.ts` (kept with its time, old names moved, the sweep by age and by vault),
  `lib/create/pendingCreation.test.ts` (a day-old creation goes with its key, which agents are settled) and
  `components/CreateVaultForm/useCreateVault.test.ts` (declined, reverted, lost, error, and the sweep on resume).

### F9: chain-scoped storage

- `openvaults:agent:<chainId>:<vault>` (with the namespace above when a base path is set). `readStoredKey` moves a
  key found under an older name (`hypervaults:agent:<chainId>:<vault>`, or `hypervaults:agent:<vault>` before chain
  scoping) to the scoped slot on first read and removes the old one; tests cover the move, the no-op second read, a
  scoped key on another chain, and empty storage.

### F10: "the old key stops working at once"

- Source: `docs/TESTNET_CHECKLIST.md` item 37 (register key A, `revokeAgent`, order with A refused) and
  `docs/knowledge/open-risks.md` R1 ("item 37 confirms a fresh address replaces the named agent"). Hyperliquid runs
  the vault's CoreWriter action a few seconds after the transaction (`lib/hyperliquid/referral.ts` relies on the same
  delay), so "at once" is now "as soon as Hyperliquid applies the change, seconds after the transaction"
  (`LeaderPanel.confirm.rotateKey.points`, `KeyHere.elsewhere`). A knowledge row for the replacement rule still
  belongs in `docs/knowledge/hyperliquid-facts.md` (outside this pass).

### F11: avatar images

- `ShowcaseView` and `VaultBits` already had `referrerPolicy="no-referrer"` and `loading="lazy"`; the wallet
  connector icon in `ConnectButton` now has `referrerPolicy="no-referrer"` too.

### Commit notes

- `web`: CSP + security headers (nonce on the server, hashed meta on Pages); key held as address only, read from
  storage at signing; export confirm + 30 s auto-hide; paste field off the password manager; chain-scoped storage
  with migration; rehype-raw removed, `react/no-danger`; copy for key replacement made conditional.
- `indexer`: fixed JSON-only headers on every answer, tested.
- `deploy/nginx`: HSTS, nosniff, referrer policy.
- `.github/workflows`: Pages refuses mainnet without a custom domain.
