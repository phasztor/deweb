#!/data/data/com.termux/files/usr/bin/env bash
# CHAPS run script for Termux. Usage:
#   ./run.sh selftest        # ladder self-check (no network)
#   ./run.sh serve [port]    # local server on :8080 (health + invite + trial page)
#   ./run.sh join <token>    # run the ladder against an invite
set -e
cd "$(dirname "$0")"

# Node + tsx are the only requirements. In Termux: pkg install nodejs
if ! command -v node >/dev/null 2>&1; then
  echo "node not found. In Termux run: pkg install nodejs" >&2
  exit 1
fi

# Install deps on first run (trystero, tsx, typescript)
if [ ! -d node_modules ]; then
  echo "installing deps..."
  npm install --no-audit --no-fund
fi

CMD="${1:-selftest}"
case "$CMD" in
  selftest) exec npx tsx src/cli.ts selftest ;;
  serve)    exec npx tsx src/cli.ts serve "${2:-8080}" ;;
  join)     exec npx tsx src/cli.ts join "$2" ;;
  test)     exec npx tsx --test test/*.test.ts ;;
  *)        echo "usage: ./run.sh <selftest|serve [port]|join <token>|test>" >&2; exit 1 ;;
esac