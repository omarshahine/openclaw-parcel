#!/usr/bin/env bash
set -euo pipefail
version="${GITHUB_REF_NAME#v}"
for ((attempt=1; attempt<=${REGISTRY_VERIFY_ATTEMPTS:-6}; attempt++)); do
  if actual=$(npm view "openclaw-parcel@$version" version) && [ "$actual" = "$version" ]; then
    echo "Registry version verified: $version"
    exit 0
  fi
  if ((attempt < ${REGISTRY_VERIFY_ATTEMPTS:-6})); then
    sleep "${REGISTRY_VERIFY_DELAY_SECONDS:-10}"
  fi
done
echo "Registry did not return the released version: $version" >&2
exit 1
