#!/bin/bash
# SPDX-License-Identifier: Apache-2.0
# Takes the kernel and its JavaScript host from a commit of nautrahq/nautra, as one pair, into src/host.
#   scripts/update-host.sh [COMMIT]      COMMIT defaults to the one in src/host/COMMIT
set -euo pipefail
cd "$(dirname "$0")/.."
to="$PWD/src/host"; commit="${1:-$(cat "$to/COMMIT")}"
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
git init -q "$work"
git -C "$work" fetch -q --depth 1 https://github.com/nautrahq/nautra "$commit"
git -C "$work" checkout -q FETCH_HEAD
(cd "$work" && bash scripts/install-almide.sh)
(cd "$work/kernel" && ../.tools/almide/almide build src/main.almd --target wasm --allow-incomplete-verification -o "$work/kernel.wasm")
patch -s "$work/playground/nautra.mjs" "$to/nautra.patch"
cp "$work"/playground/{nautra,sealed,shelf}.mjs "$work/kernel.wasm" "$to/"
git -C "$work" rev-parse HEAD > "$to/COMMIT"
