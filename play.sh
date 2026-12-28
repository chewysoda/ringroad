#!/bin/sh
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null; then
  echo "Ringroad needs Node.js 18 or newer. Install it with your package manager or from https://nodejs.org"
  exit 1
fi
exec node server.mjs "$@"
