# OpenVaults — Engineering Standards

> This page holds the cross-cutting principles both packages inherit;
> `contracts/docs/CODESTYLE.md` and `web/docs/CODESTYLE.md` only add language rules on top.

## 1. DRY — one home per capability
- Every CoreWriter action and precompile read goes through `hyper-evm-lib` (`CoreWriterLib`, `PrecompileLib`).
- ABIs and addresses reach the web app only through `web/scripts/sync-contracts.mjs`.
- UI text lives only in `web/i18n/messages.json`.

## 2. Don't invent — match the reference
- Web follows one pattern everywhere (App Router, next-intl, SCSS modules, zod + react-hook-form, `ui/` primitives).
- Contracts follow OpenZeppelin idioms; when in doubt, copy the shape of the nearest existing function.

## 3. Money first
- Units are written down at every boundary: USDC 6 decimals on EVM, 8 on Core spot, perp USD 6; share price
  `PRICE_SCALE = 1e30`; CoreWriter prices and sizes 1e8 × human value.
- Rounding always favours the vault. An unreadable balance reverts; it is never treated as zero.
- Anything that sends USDC from EVM to Core adds it to `pendingToCore` for that block, so the NAV counts it while
  it is on neither side.

## 4. Config & secrets
- Contract config is constructor/initializer arguments; vault rules are immutable after creation.
- Web config comes from `NEXT_PUBLIC_*` env read in `lib/config/` only.
- Deploy keys live in a Foundry keystore (`--account`). No private key in source, env files or scripts.

## 5. Errors
- Solidity: custom errors with the values needed to act on them (`NotReady(readyAt)`).
- Web: show the error the user can act on (`BaseError.shortMessage`), never swallow a failed transaction.

## 6. Testing
- Every contract change ships a test on the offline simulator; every bug fix ships a regression test.
- Accounting changes extend `test/Accounting.t.sol` fuzzing.
- Web logic (precision, schemas, i18n) is unit-tested with vitest.

## 7. Git & delivery
- Conventional commits: `feat(contracts):`, `fix(web):`, `docs:`. One concern per PR.
- `master` = integration. Deploys are manual and confirmed (see `docs/DEPLOY.md`).
- Commit trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
