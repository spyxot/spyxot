#!/usr/bin/env bash
# Build and pack Spyxot into .tmp/pkg/spyxot-<version>.tgz (exactly what npm and Homebrew install).
set -euo pipefail
cd "$(dirname "$0")/.."
npm run build >/dev/null
mkdir -p .tmp/pkg
rm -f .tmp/pkg/spyxot-*.tgz
tgz=$(npm pack --silent --pack-destination .tmp/pkg)
echo "$(pwd)/.tmp/pkg/$tgz"
