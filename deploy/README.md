# Hosted demo

DEV ONLY. The demo devnet (anvil + simulated HyperCore + a month of trading history) and the site, behind nginx
with TLS and an optional password. Runs entirely in Docker; the host only needs Docker and git.

## First setup (on the server)

```bash
git clone <this repo> /opt/hypervaults && cd /opt/hypervaults
git submodule update --init --recursive
git config receive.denyCurrentBranch updateInstead
cp deploy/hooks/* .git/hooks/
DOMAIN=<ip-with-dashes>.sslip.io ./deploy/setup.sh   # EMAIL=… optional, for expiry mails
```

`sslip.io` turns the IP into a hostname, so Let's Encrypt can issue a real certificate without a domain.
With a domain, list every name: `DOMAIN="example.com www.example.com <ip-with-dashes>.sslip.io"`. One certificate
covers them all; the first is the site's address and the others redirect to it. Running `setup.sh` again with more
names adds them to the certificate. Behind Cloudflare, set SSL/TLS to Full (strict).

Settings live in `deploy/.env` on the server, which is not in git: `setup.sh` writes `PUBLIC_URL` there, and the
devnet reads the platform settings it deploys with (fees, owner, builder) and its simulated markets from it. Copy
[`.env.example`](.env.example) and fill in every value: nothing has a default, and the devnet stops on a missing one.
A change takes effect when the demo is next recreated (a `[reset-demo]` commit).

## Deploy

From a laptop: `git remote add demo root@<server>:/opt/hypervaults` once, then `git push demo master`. The hook
checks out the commit, updates submodules and restarts the devnet and the site (the devnet starts over with fresh
demo history; the site rebuilds in about two minutes).

## Password

```bash
./deploy/auth.sh user alice   # add a user (asks for the password)
./deploy/auth.sh on           # require it
./deploy/auth.sh off          # open the site
./deploy/auth.sh status
```

`/rpc` (the demo chain's JSON-RPC for wallets) is never behind the password: wallets cannot send one, and the chain
holds only test money.

## Wallet

Add network: RPC `https://<domain>/rpc`, chain id `31337`, symbol `HYPE`. The header's faucet mints test USDC;
HYPE for gas: `docker compose exec devnet cast rpc anvil_setBalance <address> 0x56BC75E2D63100000 --rpc-url http://127.0.0.1:8545`
(100 HYPE).

## Operations

```bash
cd /opt/hypervaults/deploy
docker compose ps
docker compose logs -f web      # or devnet, nginx
docker compose restart devnet web   # fresh demo
docker compose down             # stop everything
docker compose run --rm certbot renew && docker compose exec nginx nginx -s reload   # monthly
```
