"""Public multi-exchange BTC spot orderbook snapshot (stdlib only).

Reads public REST order books from major spot venues, measures resting depth at
fixed distance windows from each venue's mid price and writes one small JSON
file (no API keys, no private data). Intended to run hourly from GitHub Actions
or any host that can reach the exchanges.

Output: sites/depth/data/multi/latest.json
"""

from __future__ import annotations

import argparse
import json
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_OUT = ROOT / "data" / "multi" / "latest.json"
UA = "Mozilla/5.0 (compatible; btchao-depth/1.0; +https://depth.btchao.com)"

# Relative price windows from mid. 0.05% is the common comparison window all
# enabled venues' public books cover; 0.25% / 1% are shown when available.
WINDOWS = {"005": 0.0005, "025": 0.0025, "100": 0.01}
WALL_RANGE = 0.02  # largest single price level within +/-2% of mid
TIMEOUT = 15


def fetch_json(url: str):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
        return json.loads(resp.read().decode("utf-8"))


def levels(pairs, kind):
    """Normalize [[price, qty, ...], ...] or [{'price','amount'}] to sorted (float, float)."""
    out = []
    for item in pairs:
        if isinstance(item, dict):
            p, q = item["price"], item.get("amount", item.get("qty", 0))
        else:
            p, q = item[0], item[1]
        try:
            p, q = float(p), float(q)
        except (TypeError, ValueError):
            continue
        if p > 0 and q > 0:
            out.append((p, q))
    out.sort(key=lambda x: x[0], reverse=(kind == "bid"))
    return out


def binance():
    d = fetch_json("https://data-api.binance.vision/api/v3/depth?symbol=BTCUSDT&limit=5000")
    return levels(d["bids"], "bid"), levels(d["asks"], "ask")


def okx():
    d = fetch_json("https://www.okx.com/api/v5/market/books?instId=BTC-USDT&sz=400")
    if d.get("code") != "0" or not d.get("data"):
        raise ValueError("okx code %s" % d.get("code"))
    book = d["data"][0]
    return levels(book["bids"], "bid"), levels(book["asks"], "ask")


def bitget():
    d = fetch_json("https://api.bitget.com/api/v2/spot/market/orderbook?symbol=BTCUSDT&type=step0&limit=150")
    book = d["data"]
    return levels(book["bids"], "bid"), levels(book["asks"], "ask")


def kraken():
    d = fetch_json("https://api.kraken.com/0/public/Depth?pair=XBTUSD&count=500")
    if d.get("error"):
        raise ValueError("kraken: %s" % ",".join(d["error"]))
    book = next(iter(d["result"].values()))
    return levels(book["bids"], "bid"), levels(book["asks"], "ask")


def coinbase():
    d = fetch_json("https://api.exchange.coinbase.com/products/BTC-USD/book?level=2")
    return levels(d["bids"], "bid"), levels(d["asks"], "ask")


def bybit():
    d = fetch_json("https://api.bybit.com/v5/market/orderbook?category=spot&symbol=BTCUSDT&limit=500")
    if d.get("retCode") != 0:
        raise ValueError("bybit: %s" % d.get("retMsg"))
    book = d["result"]
    return levels(book["b"], "bid"), levels(book["a"], "ask")


# id: (display name, pair, quote currency, fetcher)
VENUES = [
    ("binance", "Binance", "BTC/USDT", "USDT", binance),
    ("okx", "OKX 欧易", "BTC/USDT", "USDT", okx),
    ("bybit", "Bybit", "BTC/USDT", "USDT", bybit),
    ("coinbase", "Coinbase", "BTC/USD", "USD", coinbase),
    ("kraken", "Kraken", "XBT/USD", "USD", kraken),
    ("bitget", "Bitget", "BTC/USDT", "USDT", bitget),
]


def wall(book, mid, side):
    lo, hi = mid * (1 - WALL_RANGE), mid * (1 + WALL_RANGE)
    best = None
    for p, q in book:
        if lo <= p <= hi:
            usd = p * q
            if best is None or usd > best[0]:
                best = (usd, p)
    if best is None:
        return None
    return {"p": round(best[1], 2), "usd": round(best[0])}


def measure(bids, asks):
    if not bids or not asks:
        raise ValueError("empty order book")
    mid = (bids[0][0] + asks[0][0]) / 2
    out = {"mid": round(mid, 2), "w": {}}
    for key, win in WINDOWS.items():
        bid_floor = mid * (1 - win)
        ask_cap = mid * (1 + win)
        bid = sum(p * q for p, q in bids if p >= bid_floor)
        ask = sum(p * q for p, q in asks if p <= ask_cap)
        total = bid + ask
        out["w"][key] = {
            "b": round(bid),
            "a": round(ask),
            "imb": round(100 * bid / total, 1) if total > 0 else None,
            "full": [bids[-1][0] <= bid_floor, asks[-1][0] >= ask_cap],
        }
    out["bidWall"] = wall(bids, mid, "bid")
    out["askWall"] = wall(asks, mid, "ask")
    out["range"] = {
        "bid": round((mid - bids[-1][0]) / mid * 100, 3),
        "ask": round((asks[-1][0] - mid) / mid * 100, 3),
    }
    out["levels"] = [len(bids), len(asks)]
    return out


def collect():
    venues, skipped = [], {}
    for vid, name, pair, quote, fn in VENUES:
        try:
            bids, asks = fn()
            m = measure(bids, asks)
        except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, OSError, ValueError, KeyError, TypeError) as exc:
            skipped[vid] = "%s: %s" % (type(exc).__name__, str(exc)[:120])
            continue
        venues.append({"id": vid, "name": name, "pair": pair, "quote": quote, **m})
    if len(venues) < 2:
        raise SystemExit("too few venues reachable: %s" % json.dumps(skipped, ensure_ascii=False))
    # Order: deepest core-window book first, then by id for stability.
    venues.sort(key=lambda v: -(v["w"]["005"]["b"] + v["w"]["005"]["a"]))
    return {
        "generated": int(time.time()),
        "units": "USD",
        "windows": WINDOWS,
        "wallRange": WALL_RANGE,
        "venues": venues,
        "skipped": skipped,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    ap.add_argument("--dry-run", action="store_true", help="print JSON only")
    args = ap.parse_args()
    data = collect()
    text = json.dumps(data, ensure_ascii=False, separators=(",", ":"), sort_keys=False)
    if args.dry_run:
        print(text)
        return
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(".tmp")
    tmp.write_text(text + "\n", encoding="utf-8")
    tmp.replace(out)
    print("wrote %s: %d venues, skipped=%s" % (out, len(data["venues"]), list(data["skipped"])))


if __name__ == "__main__":
    main()
