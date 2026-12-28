#!/usr/bin/env bash
# First-time setup on the server: TLS certificate for DOMAIN, then the whole stack.
#   DOMAIN=<ip-with-dashes>.sslip.io [EMAIL=you@example.com] ./deploy/setup.sh   (no EMAIL: no expiry mails)
#   DOMAIN="example.com www.example.com old.sslip.io" ./deploy/setup.sh   (several names: one certificate, the
#   first is the site's address and the others redirect to it)
set -euo pipefail
cd "$(dirname "$0")"
: "${DOMAIN:?set DOMAIN}"
read -ra NAMES <<< "$DOMAIN"
PRIMARY=${NAMES[0]}
DOMAINS=(); for name in "${NAMES[@]}"; do DOMAINS+=(-d "$name"); done
if [ -n "${EMAIL:-}" ]; then ACCOUNT=(--email "$EMAIL"); else ACCOUNT=(--register-unsafely-without-email); fi
# deploy/.env also holds the platform settings (.env.example): only PUBLIC_URL is (re)written here.
touch .env
grep -v '^PUBLIC_URL=' .env > .env.tmp || true
echo "PUBLIC_URL=https://$PRIMARY" >> .env.tmp
mv .env.tmp .env
[ -f nginx/auth.conf ] || echo 'auth_basic off;' > nginx/auth.conf
touch nginx/htpasswd

if ! docker compose run --rm --entrypoint sh certbot -c "test -d /etc/letsencrypt/live/$PRIMARY"; then
  # Keep serving the current site while the challenge runs, if there is one.
  [ -f nginx/site.conf ] || cp nginx/site.http.conf nginx/site.conf
  docker compose up -d --no-deps nginx
fi
# Issues the certificate, or adds names to it (--expand); a certificate that already covers every name is kept.
docker compose run --rm certbot certonly --webroot -w /var/www/acme --cert-name "$PRIMARY" "${DOMAINS[@]}" \
  --expand --keep-until-expiring "${ACCOUNT[@]}" --agree-tos --non-interactive
OTHERS="${NAMES[*]:1}"
# /rpc reaches the demo devnet only where there is one (NETWORK=local); a mainnet or testnet server answers 404, and
# nginx never names a devnet host it cannot resolve.
NETWORK=$(grep -E '^NETWORK=' .env | cut -d= -f2 || true)
if [ "$NETWORK" = local ]; then RPC='proxy_pass http:\/\/devnet:8545\/;'; else RPC='return 404;'; fi
sed -e "s/PRIMARY/$PRIMARY/g" -e "s/OTHERS/${OTHERS:-_}/g" -e "s/DEVNET_RPC/$RPC/" nginx/site.https.conf.template > nginx/site.conf
# The read-only indexer on another server, when deploy/.env names it (INDEXER_HOST=indexer.example.com,
# INDEXER_UPSTREAM=<host>:<port>): its own certificate and a proxy block. Without them nothing changes.
INDEXER_HOST=$(grep -E '^INDEXER_HOST=' .env | cut -d= -f2 || true)
INDEXER_UPSTREAM=$(grep -E '^INDEXER_UPSTREAM=' .env | cut -d= -f2 || true)
if [ -n "$INDEXER_HOST" ] && [ -n "$INDEXER_UPSTREAM" ]; then
  docker compose run --rm certbot certonly --webroot -w /var/www/acme --cert-name "$INDEXER_HOST" -d "$INDEXER_HOST" \
    --keep-until-expiring "${ACCOUNT[@]}" --agree-tos --non-interactive
  sed -e "s/INDEXER_HOST/$INDEXER_HOST/g" -e "s/INDEXER_UPSTREAM/$INDEXER_UPSTREAM/g" nginx/indexer.conf.template \
    >> nginx/site.conf
fi
docker compose up -d --build
docker compose exec -T nginx nginx -s reload || true
echo "Up: https://$PRIMARY (password: $(grep -q 'auth_basic off' nginx/auth.conf && echo off || echo on))"
