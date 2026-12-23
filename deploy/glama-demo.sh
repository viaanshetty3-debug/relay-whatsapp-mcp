#!/bin/sh
# For Glama's inspector: a stdio MCP server backed by Relay's demo bridge (sample chats only,
# no WhatsApp account). The token below only protects this throwaway local demo.
set -e
cd "$(dirname "$0")/.."
export RELAY_HOME="${RELAY_HOME:-/tmp/relay-demo}" PORT="${PORT:-8787}" RELAY_DEMO_LINKED=1 \
  RELAY_AUTOLAUNCH=off RELAY_NO_BROWSER=1 RELAY_AUTO_UPDATE=off \
  BRIDGE_TOKEN="${BRIDGE_TOKEN:-relay-demo-token-not-secret-000000}"
export DATA_DIR="${DATA_DIR:-$RELAY_HOME/data}"
node src/main.js --demo >"${RELAY_HOME}.log" 2>&1 &
# Wait (up to 30 s) until the demo bridge answers; uses Node, so no curl is needed.
node -e "const u='http://127.0.0.1:'+process.env.PORT+'/healthz';let n=0;(function t(){fetch(u).then(r=>process.exit(r.ok?0:1)).catch(()=>++n<60?setTimeout(t,500):process.exit(1))})()" || true
exec node bin/relay-whatsapp-mcp.mjs mcp
