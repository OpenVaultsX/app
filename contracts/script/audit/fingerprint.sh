#!/usr/bin/env bash
# The contracts fingerprint: one id for exactly what the audit covers, and nothing else.
#
# It is derived from three git tree hashes at a revision (default HEAD):
#   contracts/src           the contract sources
#   contracts/lib/*         the pinned commit of each library submodule (from the gitlinks, so no checkout is needed)
#   contracts/foundry.toml  the compiler settings
# and is the sha256 of the canonical listing printed by `--list`. A commit that touches anything else (web/, docs/,
# tests, scripts) keeps the fingerprint; a commit that changes one byte of a source, a library pin or the compiler
# settings changes it.
#
# Usage: contracts/script/audit/fingerprint.sh [rev] [--list|--json|--short]
#   (default: prints the fingerprint alone)
set -euo pipefail

rev="HEAD"
mode="plain"
for arg in "$@"; do
    case "$arg" in
    --list | --json | --short) mode="${arg#--}" ;;
    *) rev="$arg" ;;
    esac
done

root=$(git rev-parse --show-toplevel)
cd "$root"

commit=$(git rev-parse --verify "${rev}^{commit}")
src=$(git rev-parse --verify "${commit}:contracts/src")
toml=$(git rev-parse --verify "${commit}:contracts/foundry.toml")

# Submodule pins: mode 160000 entries of contracts/lib at that commit, sorted by path.
libs=$(git ls-tree "$commit" contracts/lib/ | awk '$1 == "160000" { print $4 "=" $3 }' | sort)
if [ -z "$libs" ]; then
    echo "fingerprint: no submodules under contracts/lib at $commit" >&2
    exit 1
fi

listing=$(
    printf 'contracts/src=%s\n' "$src"
    printf 'contracts/foundry.toml=%s\n' "$toml"
    printf '%s\n' "$libs"
)
if command -v sha256sum >/dev/null 2>&1; then
    fingerprint=$(printf '%s\n' "$listing" | sha256sum | cut -d' ' -f1)
else
    fingerprint=$(printf '%s\n' "$listing" | shasum -a 256 | cut -d' ' -f1)
fi

case "$mode" in
plain) echo "$fingerprint" ;;
short) echo "${fingerprint:0:12}" ;;
list) printf '%s\n' "$listing" ;;
json)
    printf '{\n  "fingerprint": "%s",\n  "commit": "%s",\n  "components": {\n' "$fingerprint" "$commit"
    first=1
    while IFS='=' read -r path hash; do
        [ $first -eq 1 ] || printf ',\n'
        first=0
        printf '    "%s": "%s"' "$path" "$hash"
    done <<<"$listing"
    printf '\n  }\n}\n'
    ;;
esac
