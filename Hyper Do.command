#!/bin/bash
# macOS: double-click in Finder to start Hyper Do (Electron + Vite dev).
cd "$(dirname "$0")" || exit 1
# Finder starts a non-login shell: pick up Node from Homebrew / nvm / fnm / volta.
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.volta/bin:$PATH"
[ -s "$HOME/.nvm/nvm.sh" ] && . "$HOME/.nvm/nvm.sh" >/dev/null
command -v fnm >/dev/null && eval "$(fnm env)"
if ! command -v node >/dev/null; then
  echo "Node.js not found. Install it from https://nodejs.org and try again."
  read -r -p "Press Enter to close…"
  exit 1
fi
node scripts/start.mjs "$@"
status=$?
[ $status -ne 0 ] && read -r -p "Exited with code $status. Press Enter to close…"
exit $status
