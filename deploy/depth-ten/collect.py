#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""depth.btchao.com 自采：每分钟直连六所公开订单簿，按整十分钟输出挂单均值。

链路（不依赖任何第三方云端）：
    六所公开订单簿 REST（Binance / Coinbase / OKX / MEXC / Kraken / Upbit）
        └─ 每分钟 :03 并发抓取，仅当六所都成功才算一次同步观测
            └─ 每 10 分钟（n≥8 次观测）算一段均值：每档 500 美元、6 所 6 档
                ├─ 发布目录 /ten/latest.json（最近 1008 段=7 天）
                ├─ 发布目录 /ten/recent.json（末 4 段，供前端 15 秒增量轮询）
                └─ 状态目录 history.json + archive/rows-YYYY-MM.jsonl（月度归档）

口径：
- 每分钟：以中间价 ±20% 裁剪（剔除极远垃圾单）；每所中间价 mid=(买一+卖一)/2，
  可见范围 [最低买价, 最高卖价]；把挂单按成交额（价×量）聚合进 10 美元细档。
- 每段（n 次同步观测，n≥8）：
  * 中间价 = n 次中间价的算术平均（四舍五入到 2 位）。
  * 可见范围 = n 次可见范围的交集，向下/向上取整到 10 美元。
  * 每 500 美元档金额 = n 次观测里落在该档的 10 美元细档均值（精确到 0.01 美元）。
  * extra = ±0.5% / 1% / 2% / 5% 窗口内的六所共同可见金额：
    窗口比例 = min(目标, 全所最小半幅覆盖)，六所用同一比例；窗口内按 10 美元细档
    重叠比例加权求和再除以 n。extra[0] 为实际覆盖比例（前端要求六所一致）。
  * depth = min(1%, 全所最小半幅覆盖) 与六所在该比例内的 [买, 卖] 金额。
- n<8 的时段输出 [t, n, null, null] 空行，保持时间轴连续（前端会显示缺测）。
"""

import argparse
import json
import math
import os
import sys
import tempfile
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

INTERVAL = 600_000            # 10 分钟（毫秒）
SLOT = 600                    # 10 分钟（秒）
STEP = 500                    # 每档 500 美元
WINDOW = 1008                 # 7 天 = 1008 段
RECENT_ROWS = 4               # recent.json 保留末 4 段（40 分钟）
BAND = 0.20                   # 只保留中间价 ±20% 内的挂单
TARGETS = (0.005, 0.01, 0.02, 0.05)
VENUES = ["binance", "coinbase", "okx", "mexc", "kraken", "upbit"]

STATE_DIR = os.environ.get("DEPTH_COLLECT_STATE", "/opt/btchao-state/depth-collect")
OUT_FILE = os.environ.get(
    "DEPTH_COLLECT_OUT",
    "/opt/1panel/apps/openresty/openresty/www/btchao/depth/ten/latest.json",
)
OFFSET = float(os.environ.get("DEPTH_COLLECT_OFFSET", "3"))
USER_AGENT = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/124.0 Safari/537.36 btchao-depth-collect/1.0"
)
HTTP_TIMEOUT = 12

URLS = {
    "binance": "https://data-api.binance.vision/api/v3/depth?symbol=BTCUSDT&limit=5000",
    "coinbase": "https://api.exchange.coinbase.com/products/BTC-USD/book?level=2",
    "okx": "https://www.okx.com/api/v5/market/books-full?instId=BTC-USDT&sz=5000",
    "mexc": "https://api.mexc.com/api/v3/depth?symbol=BTCUSDT&limit=5000",
    "kraken": "https://api.kraken.com/0/public/Depth?pair=XBTUSD&count=500",
    "upbit": "https://api.upbit.com/v1/orderbook?markets=USDT-BTC",
}


# ---------------------------------------------------------------- 抓取与解析

def http_json(url, timeout=HTTP_TIMEOUT):
    req = urllib.request.Request(
        url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"}
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        if resp.status != 200:
            raise ValueError("http %s" % resp.status)
        return json.loads(resp.read().decode("utf-8"))


def pairs(rows):
    """把 [[price, qty, ...], ...] 转成 [(price, qty)]，丢弃非法值。"""
    out = []
    for row in rows or []:
        try:
            p = float(row[0])
            q = float(row[1])
        except (TypeError, ValueError, IndexError):
            continue
        if math.isfinite(p) and math.isfinite(q) and p > 0 and q > 0:
            out.append((p, q))
    return out


def extract(venue, data):
    """各所响应 -> (bids, asks)，元素为 (price, qty)。字段缺失时抛异常。"""
    if venue in ("binance", "mexc"):
        return pairs(data["bids"]), pairs(data["asks"])
    if venue == "coinbase":
        return pairs(data["bids"]), pairs(data["asks"])
    if venue == "okx":
        if data.get("code") != "0":
            raise ValueError("okx code %r %r" % (data.get("code"), data.get("msg")))
        book = data["data"][0]
        return pairs(book["bids"]), pairs(book["asks"])
    if venue == "kraken":
        if data.get("error"):
            raise ValueError("kraken error %r" % (data["error"],))
        book = next(iter(data["result"].values()))
        return pairs(book["bids"]), pairs(book["asks"])
    if venue == "upbit":
        unit = data[0]["orderbook_units"]
        return (
            pairs([(u["bid_price"], u["bid_size"]) for u in unit]),
            pairs([(u["ask_price"], u["ask_size"]) for u in unit]),
        )
    raise KeyError("unknown venue %r" % (venue,))


def fetch_book(venue):
    return extract(venue, http_json(URLS[venue]))


def build_observation(books):
    """books: {venue: (bids, asks)} -> 按 VENUES 顺序的每分钟观测列表。

    任一交易所缺失或数据异常都会抛异常（该分钟不计入）。
    """
    return [make_obs(*books[v]) for v in VENUES]


# ---------------------------------------------------------------- 单分钟观测

def bucket10(price):
    """10 美元细档的起始价（整数）。"""
    return (int(round(price * 100)) // 1000) * 10


def make_obs(bids, asks):
    """单所的单分钟观测：中间价、裁剪后的可见范围、10 美元细档成交额。"""
    if not bids or not asks:
        raise ValueError("empty book")
    best_bid = max(p for p, _ in bids)
    best_ask = min(p for p, _ in asks)
    if not (best_bid > 0 and best_ask > best_bid):
        raise ValueError("crossed or empty top of book")
    mid = (best_bid + best_ask) / 2.0
    if not (100.0 <= mid < 10_000_000.0):
        raise ValueError("mid out of range: %r" % (mid,))
    low_band = mid * (1.0 - BAND)
    high_band = mid * (1.0 + BAND)
    bid_levels = [(p, p * q) for p, q in bids if low_band <= p <= best_bid]
    ask_levels = [(p, p * q) for p, q in asks if best_ask <= p <= high_band]
    if not bid_levels or not ask_levels:
        raise ValueError("nothing left after trim")
    lo = min(p for p, _ in bid_levels)
    hi = max(p for p, _ in ask_levels)
    if not (lo < mid < hi):
        raise ValueError("visible range does not cover mid")
    b, a = {}, {}
    for p, usd in bid_levels:
        k = bucket10(p)
        b[k] = b.get(k, 0.0) + usd
    for p, usd in ask_levels:
        k = bucket10(p)
        a[k] = a.get(k, 0.0) + usd
    return {"mid": mid, "lo": lo, "hi": hi, "b": b, "a": a}


def _window_sum(buckets, low, high):
    """把 10 美元细档按与 [low, high) 的重叠比例加权求和。"""
    total = 0.0
    for k, v in buckets.items():
        lo = low if low > k else k
        hi = high if high < k + 10 else k + 10
        if hi > lo:
            total += v * (hi - lo) / 10.0
    return total


# ---------------------------------------------------------------- 10 分钟聚合

def aggregate_slot(t_ms, observations):
    """把一段内的 n 次同步观测合成一行 [t, n, depth, entries]。"""
    t = int(t_ms)
    n = len(observations)
    if n < 8:
        return [t, n, None, None]

    venues = []
    for i in range(len(VENUES)):
        vs = [o[i] for o in observations]
        mid = round(sum(x["mid"] for x in vs) / n, 2)
        # 共同可见范围 = n 次观测可见范围的交集：取最高下限、最低上限
        lo = math.floor(max(x["lo"] for x in vs) / 10.0) * 10
        hi = math.ceil(min(x["hi"] for x in vs) / 10.0) * 10
        if not (0 < lo < mid < hi) or hi - lo > 160_000:
            raise ValueError("bad visible range %s" % (VENUES[i],))
        bt, at = {}, {}
        for x in vs:
            for k, v in x["b"].items():
                if lo <= k < hi:
                    bt[k] = bt.get(k, 0.0) + v
            for k, v in x["a"].items():
                if lo <= k < hi:
                    at[k] = at.get(k, 0.0) + v
        bavg = {k: v / n for k, v in bt.items()}
        aavg = {k: v / n for k, v in at.items()}
        bins = []
        p = math.floor(lo / STEP) * STEP
        while p < hi:
            b = sum(v for k, v in bavg.items() if p <= k < p + STEP)
            a = sum(v for k, v in aavg.items() if p <= k < p + STEP)
            bins.append([p, round(b, 2), round(a, 2)])
            p += STEP
        if not bins or len(bins) > 322:
            raise ValueError("bad bin count %d" % len(bins))
        cap = min((mid - lo) / mid, (hi - mid) / mid)
        venues.append(
            {"mid": mid, "lo": int(lo), "hi": int(hi), "b": bavg, "a": aavg, "bins": bins, "cap": cap}
        )

    R = min(v["cap"] for v in venues)
    if not (R > 0):
        raise ValueError("zero common coverage")
    R = math.floor(R * 1e12) / 1e12

    def amounts(v, r):
        low = v["mid"] * (1.0 - r)
        high = v["mid"] * (1.0 + r)
        return round(_window_sum(v["b"], low, high), 2), round(_window_sum(v["a"], low, high), 2)

    entries, depth_side = [], []
    for v in venues:
        extra = []
        for target in TARGETS:
            r = round(min(target, R), 12)
            b, a = amounts(v, r)
            extra.append([r, b, a])
        dr = round(min(0.01, R), 12)
        db, da = amounts(v, dr)
        depth_side.append([db, da])
        entries.append([v["mid"], v["lo"], v["hi"], v["bins"], extra])
    depth = [dr, depth_side]
    return [t, n, depth, entries]


# ---------------------------------------------------------------- 历史与发布

def gap_row(t_ms):
    return [int(t_ms), 0, None, None]


def merge_history(rows, row):
    """把新行接到窗口尾部，中间跳过的时段补空行，保留最近 WINDOW 段。"""
    rows = list(rows)
    if rows:
        if row[0] <= rows[-1][0]:
            return rows
        t = rows[-1][0] + INTERVAL
        while t < row[0]:
            rows.append(gap_row(t))
            t += INTERVAL
    rows.append(row)
    return rows[-WINDOW:]


def make_payload(rows):
    """由窗口内的行生成完整 latest 载荷；没有有效行时返回 None。"""
    rows = list(rows)
    while rows and rows[0][3] is None:
        rows.pop(0)
    if not rows or all(r[3] is None for r in rows):
        return None
    return {
        "version": 1,
        "interval": INTERVAL,
        "start": rows[0][0],
        "end": rows[-1][0] + INTERVAL,
        "venues": list(VENUES),
        "step": STEP,
        "rows": rows,
    }


def recent_payload(full, k=RECENT_ROWS):
    rows = full["rows"][-k:]
    return {
        "version": 1,
        "interval": INTERVAL,
        "start": rows[0][0],
        "end": full["end"],
        "venues": list(VENUES),
        "step": STEP,
        "rows": rows,
    }


def atomic_write(path, data_bytes):
    directory = os.path.dirname(path) or "."
    os.makedirs(directory, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".tmp-", dir=directory)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data_bytes)
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp, 0o644)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def read_json(path):
    try:
        with open(path, "rb") as f:
            return json.loads(f.read().decode("utf-8"))
    except (OSError, ValueError):
        return None


def load_history(state_dir):
    """读本地 history.json；只接受当前口径（六所名一致、连续、在 7 天窗口内）。"""
    q = read_json(os.path.join(state_dir, "history.json"))
    if not isinstance(q, dict):
        return []
    if q.get("version") != 1 or q.get("interval") != INTERVAL or q.get("venues") != VENUES:
        return []
    rows = q.get("rows")
    if not isinstance(rows, list) or not rows:
        return []
    for a, b in zip(rows, rows[1:]):
        if not (isinstance(a, list) and isinstance(b, list) and len(a) == 4 and len(b) == 4):
            return []
        if b[0] != a[0] + INTERVAL:
            return []
    now_ms = int(time.time() * 1000)
    if now_ms - (rows[-1][0] + INTERVAL) > (WINDOW - 1) * INTERVAL:
        return []
    return rows[-WINDOW:]


def append_archive(state_dir, row):
    """按月（GMT+8）把有效行追加到 jsonl 归档，留作 7 天窗口以外的历史。"""
    if row[3] is None:
        return
    archive_dir = os.path.join(state_dir, "archive")
    os.makedirs(archive_dir, exist_ok=True)
    month = time.strftime("%Y-%m", time.gmtime(row[0] / 1000 + 8 * 3600))
    path = os.path.join(archive_dir, "rows-%s.jsonl" % month)
    last_t = -1
    if os.path.exists(path):
        try:
            with open(path, "rb") as f:
                f.seek(0, os.SEEK_END)
                size = f.tell()
                f.seek(max(0, size - 8192))
                tail = f.read().decode("utf-8", "ignore").strip().splitlines()
            if tail:
                last_t = json.loads(tail[-1])[0]
        except (OSError, ValueError):
            last_t = -1
    if row[0] > last_t:
        with open(path, "a", encoding="utf-8") as f:
            f.write(json.dumps(row, separators=(",", ":")) + "\n")


def publish(rows, state_dir, out_file, recent_file=None):
    """写 latest.json / recent.json / history.json；返回 latest 载荷或 None。"""
    full = make_payload(rows)
    if full is None:
        return None
    if recent_file is None:
        recent_file = os.path.join(os.path.dirname(out_file), "recent.json")
    data = json.dumps(full, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    recent = json.dumps(recent_payload(full), ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    atomic_write(os.path.join(state_dir, "history.json"), data)
    atomic_write(out_file, data)
    atomic_write(recent_file, recent)
    return full


def fmt_local(ms):
    tz = timezone(timedelta(hours=8))
    return datetime.fromtimestamp(ms / 1000, tz).strftime("%Y-%m-%d %H:%M")


# ---------------------------------------------------------------- 采集与主循环

def fetch_all():
    """并发抓六所并生成一次同步观测；任一失败即抛异常。"""
    with ThreadPoolExecutor(max_workers=len(VENUES)) as pool:
        futures = {v: pool.submit(fetch_book, v) for v in VENUES}
        books = {v: f.result() for v, f in futures.items()}
    return build_observation(books)


def collect_minute(deadline, tries=3):
    """在 deadline 前尽量完成一次六所同步观测；失败返回 None。"""
    last = None
    for attempt in range(1, tries + 1):
        try:
            return fetch_all()
        except Exception as exc:  # noqa: BLE001
            last = exc
            if attempt >= tries or time.time() + 4 >= deadline:
                break
            time.sleep(4)
    print("[depth-collect] minute skipped: %s: %s" % (type(last).__name__, last), flush=True)
    return None


def slot_of(minute_epoch):
    return (int(minute_epoch) // SLOT) * SLOT * 1000


def finalize(slots, t_ms, rows, state_dir, out_file, recent_file):
    """聚合并发布一个已结束的 10 分钟段；返回更新后的 rows。"""
    obs_map = slots.pop(t_ms, {})
    observations = [obs_map[k] for k in sorted(obs_map)]
    row = aggregate_slot(t_ms, observations)
    rows = merge_history(rows, row)
    full = publish(rows, state_dir, out_file, recent_file)
    append_archive(state_dir, row)
    if full is not None:
        print(
            "[depth-collect] %s n=%d %s"
            % (
                datetime.fromtimestamp(t_ms / 1000, timezone.utc).strftime("%H:%M"),
                row[1],
                "valid" if row[3] else "gap",
            ),
            flush=True,
        )
    else:
        print(
            "[depth-collect] slot %s n=%d gap (no valid row yet)" % (fmt_local(t_ms), row[1]),
            flush=True,
        )
    return rows


def run(state_dir=None, out_file=None, once=False, offset=OFFSET):
    state_dir = state_dir or STATE_DIR
    out_file = out_file or OUT_FILE
    recent_file = os.path.join(os.path.dirname(out_file), "recent.json")
    os.makedirs(state_dir, exist_ok=True)
    rows = load_history(state_dir)
    if rows:
        print(
            "[depth-collect] resume %d rows, last end %s GMT+8"
            % (len(rows), fmt_local(rows[-1][0] + INTERVAL)),
            flush=True,
        )
    elif not os.path.exists(out_file):
        print("[depth-collect] cold start, no history", flush=True)

    if once:
        obs = fetch_all()
        for v, o in zip(VENUES, obs):
            print(
                "%-9s mid=%.2f lo=%.0f hi=%.0f buckets=%d/%d"
                % (v, o["mid"], o["lo"], o["hi"], len(o["b"]), len(o["a"])),
                flush=True,
            )
        n = len(obs)
        t_ms = slot_of(int(time.time() // 60) * 60)
        print("once at %s, n=%d for slot %s" % (fmt_local(int(time.time() * 1000)), n, fmt_local(t_ms)), flush=True)
        return 0

    slots = {}
    while True:
        now = time.time()
        for t_ms in sorted(slots):
            if t_ms + INTERVAL <= int(now * 1000):
                rows = finalize(slots, t_ms, rows, state_dir, out_file, recent_file)
        nxt = (int(now) // 60 + 1) * 60 + offset
        time.sleep(max(0.0, nxt - time.time()))
        minute = int(time.time() // 60) * 60
        obs = collect_minute(minute + 55)
        if obs is not None:
            slots.setdefault(slot_of(minute), {})[minute] = obs
        # 兜底：太久没成功的时段也要落空行，避免前端一直显示旧时段
        stale = [t for t in slots if t + 2 * INTERVAL <= int(time.time() * 1000)]
        for t_ms in stale:
            rows = finalize(slots, t_ms, rows, state_dir, out_file, recent_file)


def main():
    ap = argparse.ArgumentParser(description="self-hosted six-venue 10-minute BTC spot depth collector")
    ap.add_argument("--state", default=None, help="state directory (default %s)" % STATE_DIR)
    ap.add_argument("--out", default=None, help="latest.json output path (default %s)" % OUT_FILE)
    ap.add_argument("--offset", type=float, default=OFFSET, help="seconds after each minute to fetch")
    ap.add_argument("--once", action="store_true", help="fetch one observation and print summary, exit")
    args = ap.parse_args()
    try:
        return run(state_dir=args.state, out_file=args.out, once=args.once, offset=args.offset)
    except KeyboardInterrupt:
        return 0
    except Exception as exc:  # noqa: BLE001
        print("[depth-collect] fatal: %s: %s" % (type(exc).__name__, exc), file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    sys.exit(main())
