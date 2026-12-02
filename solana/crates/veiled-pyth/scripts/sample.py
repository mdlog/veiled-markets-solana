#!/usr/bin/env python3
"""Sample a devnet PriceUpdateV2 account's cadence (stdlib only).

Polls getAccountInfo every `--interval` seconds, `--count` times, and appends one JSON
row per poll to `samples/<stem>.jsonl`:

    {"wall": 1764..., "publish_time": 1764..., "posted_slot": 412..., "price": ...,
     "conf": ..., "exponent": ..., "verification": "Full"|"Partial(n)"}

At the end it prints the update intervals between distinct (publish_time, posted_slot)
updates: count, min, median and max, plus the staleness (wall - publish_time) seen.

Usage:
    python3 scripts/sample.py 7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE sol-usd \
        --count 40 --interval 15   # ~10 minutes, the W4 cadence measurement

Needs network access to https://api.devnet.solana.com.
"""

import argparse
import base64
import json
import statistics
import struct
import sys
import time
import urllib.request

RPC = "https://api.devnet.solana.com"
DISC = bytes([0x22, 0xF1, 0x23, 0x63, 0x9D, 0x7E, 0xF4, 0xCD])


def fetch(address: str) -> bytes:
    body = json.dumps({
        "jsonrpc": "2.0", "id": 1, "method": "getAccountInfo",
        "params": [address, {"encoding": "base64"}],
    }).encode()
    req = urllib.request.Request(RPC, data=body, headers={"content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=20) as r:
        resp = json.load(r)
    value = (resp.get("result") or {}).get("value")
    if not value:
        raise RuntimeError(f"no account data: {json.dumps(resp)[:200]}")
    data, encoding = value["data"]
    assert encoding == "base64", encoding
    return base64.b64decode(data)


def parse(data: bytes) -> dict:
    assert data[:8] == DISC, "not a PriceUpdateV2 account"
    tag = data[40]
    if tag == 0:
        verification, m = f"Partial({data[41]})", 42
    elif tag == 1:
        verification, m = "Full", 41
    else:
        raise ValueError(f"unknown verification tag {tag}")
    feed = data[m:m + 32].hex()
    price, conf = struct.unpack_from("<qQ", data, m + 32)
    (expo,) = struct.unpack_from("<i", data, m + 48)
    publish_time, prev = struct.unpack_from("<qq", data, m + 52)
    ema_price, ema_conf = struct.unpack_from("<qQ", data, m + 68)
    (posted_slot,) = struct.unpack_from("<Q", data, m + 84)
    return {
        "feed_id": feed, "price": price, "conf": conf, "exponent": expo,
        "publish_time": publish_time, "prev_publish_time": prev,
        "ema_price": ema_price, "ema_conf": ema_conf,
        "posted_slot": posted_slot, "verification": verification,
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("address")
    ap.add_argument("stem")
    ap.add_argument("--count", type=int, default=40)
    ap.add_argument("--interval", type=float, default=15.0)
    args = ap.parse_args()

    path = f"samples/{args.stem}.jsonl"
    print(f"sampling {args.address} -> {path} ({args.count}x every {args.interval}s)")
    seen: list[dict] = []
    for i in range(args.count):
        wall = int(time.time())
        try:
            row = {"wall": wall, **parse(fetch(args.address))}
        except Exception as e:  # keep sampling through transient RPC errors
            print(f"[{i}] error: {e}", file=sys.stderr)
            row = {"wall": wall, "error": str(e)}
        with open(path, "a") as f:
            f.write(json.dumps(row) + "\n")
        seen.append(row)
        print(f"[{i}] publish_time={row.get('publish_time')} slot={row.get('posted_slot')} {row.get('verification')}")
        if i + 1 < args.count:
            time.sleep(args.interval)

    updates = [r for r in seen if "publish_time" in r]
    distinct = [r for i, r in enumerate(updates)
                if i == 0 or (r["publish_time"], r["posted_slot"]) !=
                (updates[i - 1]["publish_time"], updates[i - 1]["posted_slot"])]
    gaps = [b["publish_time"] - a["publish_time"]
            for a, b in zip(distinct, distinct[1:]) if b["publish_time"] > a["publish_time"]]
    stale = [r["wall"] - r["publish_time"] for r in updates]
    print(f"samples={len(updates)} distinct_updates={len(distinct)}")
    if gaps:
        print(f"update_interval_secs min={min(gaps)} median={statistics.median(gaps)} max={max(gaps)}")
    if stale:
        print(f"staleness_secs min={min(stale)} median={statistics.median(stale)} max={max(stale)}")


if __name__ == "__main__":
    main()
