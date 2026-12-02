#!/bin/sh
# Capture one PriceUpdateV2 fixture from devnet.
#
# Usage:  sh fixtures/fetch.sh <base58-address> <stem>
# Example: sh fixtures/fetch.sh 7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE sol-usd
#
# Writes fixtures/<stem>.base64 (raw account data) and fixtures/<stem>.json
# (address, owner, data length, slot). The feed id is asserted by
# tests/parse.rs, which maps each stem to its expected feed.

set -eu
cd "$(dirname "$0")"

addr="${1:?usage: fetch.sh <base58-address> <stem>}"
stem="${2:?usage: fetch.sh <base58-address> <stem>}"

resp="$(curl -s -X POST https://api.devnet.solana.com \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"getAccountInfo","params":["'"$addr"'",{"encoding":"base64"}]}')"

python3 - "$resp" "$addr" "$stem" <<'EOF'
import json, sys
resp, addr, stem = sys.argv[1], sys.argv[2], sys.argv[3]
body = json.loads(resp)
value = (body.get("result") or {}).get("value")
if not value:
    sys.exit(f"no account data for {addr}: {resp[:200]}")
data, encoding = value["data"]
assert encoding == "base64", encoding
owner = value["owner"]
with open(f"{stem}.base64", "w") as f:
    f.write(data + "\n")
meta = {
    "address": addr,
    "owner": owner,
    "data_length": len(__import__("base64").b64decode(data)),
    "slot": body["result"]["context"]["slot"],
}
with open(f"{stem}.json", "w") as f:
    json.dump(meta, f, indent=2)
    f.write("\n")
print(json.dumps(meta))
EOF
