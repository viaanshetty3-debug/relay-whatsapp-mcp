#!/usr/bin/env bash
# Linux CI: exercise npm's installed executable outside the checkout.
set -euo pipefail

scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
export TMPDIR="$scratch"
mkdir "$scratch/home"
version=$(node -p "require('./package.json').version")
HOME="$scratch/home" npm pack --pack-destination "$scratch" --ignore-scripts >/dev/null
cd "$scratch"
HOME="$scratch/home" npm install --global --prefix "$scratch/prefix" \
  --registry=https://registry.npmjs.org --no-audit --no-fund "./relay-whatsapp-mcp-$version.tgz"

# Give the CLI only a disposable home and the runtime PATH. Fail on any fetch,
# including one attempted by a child process; npm's dependency install is over.
relay() {
  env -i TMPDIR="$scratch" HOME="$scratch/home" PATH="$PATH" RELAY_HOME="$scratch/settings" \
    NODE_OPTIONS='--import=data:text/javascript,globalThis.fetch=()=>process.exit(99)' \
    timeout 15s "$scratch/prefix/bin/relay-whatsapp-mcp" "$@"
}

output=$(relay --version)
[[ $output == "$version" ]]
status=0
output=$(relay doctor --offline 2>&1) || status=$?
[[ $status == 1 && $output == 'Setup file missing. Run relay-whatsapp-mcp setup.' ]]
printf '\n\n' | relay setup >/dev/null
output=$(relay doctor --offline 2>&1)
[[ $output == 'Local settings passed the offline check. Next, run relay-whatsapp-mcp start.' ]]
