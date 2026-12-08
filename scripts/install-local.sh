#!/usr/bin/env bash
# Install this checkout with Homebrew, the way users will (`brew install spyxot`), through a local tap.
#   scripts/install-local.sh            install or reinstall
#   scripts/install-local.sh --remove   uninstall and drop the local tap
# Homebrew installs its own Node as a dependency if it is not there yet.
set -euo pipefail
cd "$(dirname "$0")/.."
TAP="spyxot/local"
if [[ "${1:-}" == "--remove" ]]; then
  brew uninstall --formula "$TAP/spyxot" 2>/dev/null || true
  brew untap "$TAP" 2>/dev/null || true
  echo "Removed Spyxot and the $TAP tap."
  exit 0
fi
tgz=$(scripts/pack.sh)
sha=$(shasum -a 256 "$tgz" | awk '{print $1}')
brew tap-new --no-git "$TAP" >/dev/null 2>&1 || true
dir="$(brew --repository)/Library/Taps/spyxot/homebrew-local/Formula"
mkdir -p "$dir"
sed -e "s|@URL@|file://$tgz|" -e "s|@SHA256@|$sha|" packaging/homebrew/spyxot.rb.template > "$dir/spyxot.rb"
HOMEBREW_NO_AUTO_UPDATE=1 brew reinstall --formula "$TAP/spyxot" 2>/dev/null || HOMEBREW_NO_AUTO_UPDATE=1 brew install --formula "$TAP/spyxot"
echo
echo "Installed: $(command -v spyxot)"
spyxot --help | head -1
