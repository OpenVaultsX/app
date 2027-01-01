# AGENTS.md — web

OpenVaults web app (Next.js App Router, React 19, TypeScript, wagmi/viem, @nktkas/hyperliquid).

## Read first

- **`docs/CODESTYLE.md`**: this package's patterns. **`../CONTRIBUTING.md`**, "Engineering rules": the rules both
  packages follow.
- **`../ARCHITECTURE.md`**: what the contracts do and who can call what. **`docs/APP_MAP.md`**: where each figure on
  the site comes from.

## Essentials

- `npm run dev` · `npm run lint` · `npm run typecheck` · `npm test` · `npm run build`.
- Network from `NEXT_PUBLIC_NETWORK` (`testnet` | `mainnet` | `local`); see `.env.example`.
- After any contract change or deploy: `npm run contracts:sync` (ABIs + addresses from `../contracts`).
- `npm run design:check` counts visual habits that read as AI-generated (glass blur, glows, gradient washes,
  pills, endless animations, `·`-joined meta strings) against budgets; keep it passing. Copy goes through the
  anti-slop check.
- UI strings only in `i18n/messages.json`; the test suite checks every key the code uses is defined. English only.
- The leader's API key is generated and stored in the browser (`lib/hyperliquid/agentKey.ts`); only its address
  goes on-chain. Never send it anywhere.
- Every write first passes the Terms gate (`lib/hooks/useTermsAcceptance.ts`): `useTx.run` calls `ensureAccepted`,
  paths that throw call `requireAccepted` and their catch blocks ignore `isTermsDeclined`. The wallet signs the
  message for `TERMS_VERSION` (`lib/config/terms.ts`) once; the signature stays in localStorage. A new write path
  must go through `useTx` or call the gate itself.
