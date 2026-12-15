#!/usr/bin/env bash
# First-time setup on the server: TLS certificate for DOMAIN, then the whole stack.
#   DOMAIN=<ip-with-dashes>.sslip.io [EMAIL=you@example.com] ./deploy/setup.sh   (no EMAIL: no expiry mails)
set -euo pipefail
cd "$(dirname "$0")"
: "${DOMAIN:?set DOMAIN}"
if [ -n "${EMAIL:-}" ]; then ACCOUNT=(--email "$EMAIL"); else ACCOUNT=(--register-unsafely-without-email); fi
echo "PUBLIC_URL=https://$DOMAIN" > .env
[ -f nginx/auth.conf ] || echo 'auth_basic off;' > nginx/auth.conf
touch nginx/htpasswd

if ! docker compose run --rm --entrypoint sh certbot -c "test -d /etc/letsencrypt/live/$DOMAIN"; then
  cp nginx/site.http.conf nginx/site.conf
  docker compose up -d --no-deps nginx
  docker compose run --rm certbot certonly --webroot -w /var/www/acme -d "$DOMAIN" \
    "${ACCOUNT[@]}" --agree-tos --non-interactive
fi
sed "s/DOMAIN/$DOMAIN/g" nginx/site.https.conf.template > nginx/site.conf
docker compose up -d --build
docker compose exec -T nginx nginx -s reload || true
echo "Up: https://$DOMAIN (password: $(grep -q 'auth_basic off' nginx/auth.conf && echo off || echo on))"
