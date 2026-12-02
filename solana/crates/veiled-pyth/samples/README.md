10-minute cadence samples, one JSON row per ~15 s poll (see `scripts/sample.py`).
`sol-usd.jsonl` (19 updates, 31–35 s apart) and `btc-usd.jsonl` (10 updates, 62–89 s
apart) are the live measurements backing the report; `eth-usd.jsonl` is 40 polls of
the same ~15-day-old `publish_time`, confirming the feed is stale.
