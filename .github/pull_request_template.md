## What and why

One concern per pull request. Link the issue: `Fixes #12` or `Refs #12`.

## Checks

- [ ] `cd contracts && forge fmt --check && forge test`
- [ ] `cd web && npx prettier --check . && npm run lint && npm run typecheck && npm test && npm run build`
- [ ] ABI changed: `forge build && cd ../web && npm run contracts:sync`, generated files committed
- [ ] Behaviour, an interface or a parameter changed: docs updated
- [ ] Copy on the site: `npm run design:check`
