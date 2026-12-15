#!/usr/bin/env bash
# Password on the site (everything except /rpc).
#   ./deploy/auth.sh on            require a password
#   ./deploy/auth.sh off           open the site
#   ./deploy/auth.sh user NAME     add or change a user (asks for the password)
#   ./deploy/auth.sh status
set -euo pipefail
cd "$(dirname "$0")"
reload() { docker compose exec -T nginx nginx -s reload >/dev/null && echo "nginx reloaded"; }
case "${1:-status}" in
  on)
    [ -s nginx/htpasswd ] || { echo "No users yet: ./deploy/auth.sh user NAME"; exit 1; }
    printf 'auth_basic "OpenVaults";\nauth_basic_user_file /etc/nginx/htpasswd;\n' > nginx/auth.conf
    reload ;;
  off)
    echo 'auth_basic off;' > nginx/auth.conf
    reload ;;
  user)
    name="${2:?usage: ./deploy/auth.sh user NAME}"
    read -rsp "Password for $name: " password; echo
    touch nginx/htpasswd
    grep -v "^$name:" nginx/htpasswd > nginx/htpasswd.tmp || true
    docker run --rm httpd:2.4-alpine htpasswd -nbB "$name" "$password" | head -1 >> nginx/htpasswd.tmp
    mv nginx/htpasswd.tmp nginx/htpasswd
    echo "user $name saved"
    reload || true ;;
  status)
    if grep -q 'auth_basic off' nginx/auth.conf 2>/dev/null; then echo "password: off"; else echo "password: on"; fi
    echo "users: $(cut -d: -f1 nginx/htpasswd 2>/dev/null | tr '\n' ' ')" ;;
  *) echo "usage: $0 on|off|user NAME|status"; exit 1 ;;
esac
