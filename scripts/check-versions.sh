#!/usr/bin/env bash
#
# Verify that all plugin version sources agree.
# Exits non-zero if any disagree; prints a table either way.

set -euo pipefail
cd "$(dirname "$0")/.."

if ! command -v jq >/dev/null 2>&1; then
  echo "error: jq is required (brew install jq / apt-get install jq)" >&2
  exit 2
fi

read_version() {
  local file="$1" query="$2" version
  if ! version=$(jq -er "$query | select(type == \"string\" and length > 0)" "$file"); then
    echo "error: $file must contain a nonempty string version" >&2
    return 1
  fi
  printf '%s' "$version"
}
v_pkg=$(read_version package.json '.version')
v_marketplace=$(read_version marketplace.json '.plugins[0].version')

printf "%-40s %s\n" "File" "Version"
printf "%-40s %s\n" "----" "-------"
printf "%-40s %s\n" "package.json"       "$v_pkg"
printf "%-40s %s\n" "marketplace.json"   "$v_marketplace"

if [ "$v_pkg" != "$v_marketplace" ]; then
  echo
  echo "FAIL: version sources disagree." >&2
  exit 1
fi

echo
echo "OK: all version sources agree on $v_pkg"
